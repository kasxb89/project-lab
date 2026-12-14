package common

import (
	"bytes"
	"net/url"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/gin-gonic/gin"
	"github.com/go-redis/redis/v8"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRedisConnectionAndCacheContracts(t *testing.T) {
	previousClient, previousEnabled, previousDebug, previousSync := RDB, RedisEnabled, DebugEnabled, SyncFrequency
	LogWriterMu.Lock()
	previousWriter := gin.DefaultWriter
	var logs bytes.Buffer
	gin.DefaultWriter = &logs
	LogWriterMu.Unlock()
	t.Cleanup(func() {
		if RDB != nil && RDB != previousClient {
			_ = RDB.Close()
		}
		RDB, RedisEnabled, DebugEnabled, SyncFrequency = previousClient, previousEnabled, previousDebug, previousSync
		LogWriterMu.Lock()
		gin.DefaultWriter = previousWriter
		LogWriterMu.Unlock()
	})
	for _, key := range []string{"REDIS_POOL_SIZE", "REDIS_DIAL_TIMEOUT_MS", "REDIS_READ_TIMEOUT_MS", "REDIS_WRITE_TIMEOUT_MS", "REDIS_POOL_TIMEOUT_MS"} {
		t.Setenv(key, "")
	}
	DebugEnabled = true

	t.Run("authenticated cache operations expire and never log credentials", func(t *testing.T) {
		server := miniredis.RunT(t)
		const username, password = "cache-user", "synthetic-redis-password-only"
		server.RequireUserAuth(username, password)
		connection := url.URL{Scheme: "redis", Host: server.Addr(), User: url.UserPassword(username, password)}
		// URL options cannot disable the deployment's resource/latency bounds
		// or re-enable retries of non-idempotent commands.
		connection.RawQuery = "pool_size=99999&min_idle_conns=99999&read_timeout=-1&write_timeout=-1&dial_timeout=-1&pool_timeout=-1&max_retries=5"
		t.Setenv("REDIS_CONN_STRING", connection.String())
		require.NoError(t, InitRedisClient())
		require.True(t, RedisEnabled)
		client := RDB
		t.Cleanup(func() { _ = client.Close() })
		options := client.Options()
		assert.Equal(t, 10, options.PoolSize)
		assert.Equal(t, 1, options.MinIdleConns)
		assert.Equal(t, time.Second, options.DialTimeout)
		assert.Equal(t, 500*time.Millisecond, options.ReadTimeout)
		assert.Equal(t, 500*time.Millisecond, options.WriteTimeout)
		assert.Equal(t, 500*time.Millisecond, options.PoolTimeout)
		assert.Zero(t, options.MaxRetries)

		const key, secret = "synthetic-sensitive-session-id", "synthetic-sensitive-api-key"
		require.NoError(t, RedisSet(key, secret, time.Minute))
		value, err := RedisGet(key)
		require.NoError(t, err)
		assert.Equal(t, secret, value)
		require.NoError(t, RedisDel(key))
		_, err = RedisGet(key)
		require.ErrorIs(t, err, redis.Nil)

		entry := struct {
			ID     int
			Secret string
		}{ID: 1, Secret: secret}
		require.NoError(t, RedisHSetObj(key, &entry, time.Minute))
		require.NoError(t, RedisHSetField(key, "Secret", secret+"-updated"))
		require.NoError(t, RedisHGetObj(key, &entry))
		assert.Equal(t, secret+"-updated", entry.Secret)
		assert.Equal(t, time.Minute, server.TTL(key))
		server.FastForward(2 * time.Minute)
		require.ErrorIs(t, RedisHGetObj(key, &entry), redis.Nil)
		require.NoError(t, RedisDelKey(key))

		assert.NotContains(t, logs.String(), key)
		assert.NotContains(t, logs.String(), secret)
		assert.NotContains(t, logs.String(), password)
		assert.NotContains(t, logs.String(), connection.String())
	})

	t.Run("invalid configuration is rejected without leaking input", func(t *testing.T) {
		const secret = "synthetic-secret-not-for-logs"
		for _, raw := range []string{"redis://:" + secret + "@localhost:invalid", "https://" + secret} {
			_, err := redisClientOptions(raw)
			require.Error(t, err)
			assert.NotContains(t, err.Error(), secret)
		}
		for _, entry := range []struct{ key, value string }{
			{"REDIS_POOL_SIZE", "0"}, {"REDIS_POOL_SIZE", "129"},
			{"REDIS_READ_TIMEOUT_MS", "-1"}, {"REDIS_WRITE_TIMEOUT_MS", "10001"},
			{"REDIS_POOL_TIMEOUT_MS", secret},
		} {
			t.Run(entry.key+entry.value, func(t *testing.T) {
				t.Setenv(entry.key, entry.value)
				_, err := redisClientOptions("redis://127.0.0.1:6384/0")
				require.Error(t, err)
				assert.Contains(t, err.Error(), entry.key)
				assert.NotContains(t, err.Error(), secret)
			})
		}
	})

	t.Run("bad authentication fails startup without leaving Redis enabled", func(t *testing.T) {
		server := miniredis.RunT(t)
		server.RequireAuth("expected-synthetic-password")
		t.Setenv("REDIS_CONN_STRING", "redis://:wrong-synthetic-password@"+server.Addr()+"/0")
		err := InitRedisClient()
		require.Error(t, err)
		assert.False(t, RedisEnabled)
		assert.Nil(t, RDB)
		assert.NotContains(t, err.Error(), "wrong-synthetic-password")
		assert.NotContains(t, logs.String(), "wrong-synthetic-password")
	})
}
