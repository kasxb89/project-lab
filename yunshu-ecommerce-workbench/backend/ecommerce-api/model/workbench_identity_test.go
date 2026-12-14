package model

import (
	"os"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	"gorm.io/gorm/schema"
)

func TestWorkbenchIdentityPostgres(t *testing.T) {
	dsn := os.Getenv("TEST_ECOMMERCE_IDENTITY_DSN")
	if dsn == "" {
		t.Skip("fresh synthetic PostgreSQL DSN not configured")
	}
	db, err := gorm.Open(postgres.New(postgres.Config{DSN: dsn, PreferSimpleProtocol: true}), &gorm.Config{
		Logger:         logger.Default.LogMode(logger.Silent),
		NamingStrategy: schema.NamingStrategy{TablePrefix: "identity_projection_"},
	})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, sqlDB.Close()) })
	var name string
	require.NoError(t, db.Raw("SELECT current_database()").Scan(&name).Error)
	require.True(t, strings.HasPrefix(name, "codex_"), "only a fresh synthetic Codex test database is permitted")
	require.False(t, db.Migrator().HasTable(&User{}), "identity regression requires a fresh synthetic fixture")
	require.False(t, db.Migrator().HasTable(&YunshuWalletAccount{}), "identity regression requires a fresh synthetic fixture")
	require.NoError(t, db.AutoMigrate(&User{}, &YunshuWalletAccount{}))
	t.Cleanup(func() { require.NoError(t, db.Migrator().DropTable(&YunshuWalletAccount{}, &User{})) })
	previousDB, previousType := DB, common.MainDatabaseType()
	DB = db
	common.SetMainDatabaseType(common.DatabaseTypePostgreSQL)
	initCol()
	t.Cleanup(func() {
		DB = previousDB
		common.SetMainDatabaseType(previousType)
		initCol()
	})
	const owner = "user_10000000-0000-4000-8000-000000000001"
	const masked = "+86138****0001"
	input := YunshuWalletInput{OwnerID: owner, IdentityChannel: "phone", IdentityMasked: masked}

	t.Run("rejects unverified display input before creating users", func(t *testing.T) {
		for _, invalid := range []YunshuWalletInput{
			{OwnerID: "bad owner", IdentityChannel: "phone", IdentityMasked: masked},
			{OwnerID: owner, IdentityChannel: "email", IdentityMasked: masked},
			{OwnerID: owner, IdentityChannel: "phone", IdentityMasked: "+8613800000001"},
		} {
			_, err := ExecuteYunshuWallet("identity", invalid)
			assert.ErrorIs(t, err, ErrYunshuWalletInput)
		}
		var count int64
		require.NoError(t, db.Model(&User{}).Count(&count).Error)
		assert.Zero(t, count)
	})

	raw, err := ExecuteYunshuWallet("identity", input)
	require.NoError(t, err)
	result, ok := raw.(map[string]any)
	require.True(t, ok)
	id, ok := result["gatewayUserId"].(int)
	require.True(t, ok)
	assert.Equal(t, map[string]any{"schema": 1, "source": "ecommerce-api", "ownerId": owner, "gatewayUserId": id, "identityChannel": "phone", "identityMasked": masked}, result)
	var initial User
	require.NoError(t, db.First(&initial, id).Error)
	assert.Equal(t, "手机用户 138****0001", initial.DisplayName)
	assert.Nil(t, initial.PhoneE164)
	assert.Equal(t, common.RoleCommonUser, initial.Role)
	assert.Zero(t, initial.Quota)

	t.Run("projects an existing funded user without touching authentication or funds", func(t *testing.T) {
		require.NoError(t, db.Model(&initial).Updates(map[string]any{"display_name": "云枢创作用户", "quota": 100000, "used_quota": 123, "auth_version": 7}).Error)
		var before User
		require.NoError(t, db.First(&before, id).Error)
		_, err := ExecuteYunshuWallet("identity", input)
		require.NoError(t, err)
		var after User
		require.NoError(t, db.First(&after, id).Error)
		before.DisplayName = "手机用户 138****0001"
		assert.Equal(t, before, after, "only the generic display name changes")
	})

	t.Run("keeps the mapping auth and wallet while preserving a custom name", func(t *testing.T) {
		require.NoError(t, db.Model(&initial).Updates(map[string]any{"display_name": "运营自定义昵称", "quota": 100000, "used_quota": 123, "auth_version": 7}).Error)
		var before User
		require.NoError(t, db.First(&before, id).Error)
		for range 2 {
			repeated, err := ExecuteYunshuWallet("identity", input)
			require.NoError(t, err)
			assert.Equal(t, result, repeated)
		}
		var after User
		require.NoError(t, db.First(&after, id).Error)
		assert.Equal(t, before, after, "identity projection cannot modify credentials, funds, native bindings or an administrator's nickname")
		var count int64
		require.NoError(t, db.Model(&User{}).Count(&count).Error)
		assert.EqualValues(t, 1, count)
	})

	t.Run("never claims a native or privileged account by phone", func(t *testing.T) {
		phone := "+8613800000001"
		native := User{Username: "native-phone", Password: "synthetic-native-password", DisplayName: "原生手机号用户", PhoneE164: &phone, AffCode: "native-phone-aff", Group: "native", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Quota: 99}
		require.NoError(t, db.Create(&native).Error)
		other := input
		other.OwnerID = "user_10000000-0000-4000-8000-000000000002"
		created, err := ExecuteYunshuWallet("identity", other)
		require.NoError(t, err)
		otherID := created.(map[string]any)["gatewayUserId"].(int)
		assert.NotEqual(t, id, otherID)
		assert.NotEqual(t, native.Id, otherID)
		var unchanged User
		require.NoError(t, db.First(&unchanged, native.Id).Error)
		assert.Equal(t, native, unchanged)

		for _, state := range []struct {
			role, status int
			want         error
		}{
			{common.RoleAdminUser, common.UserStatusEnabled, ErrYunshuWalletConflict},
			{common.RoleRootUser, common.UserStatusEnabled, ErrYunshuWalletConflict},
			{common.RoleCommonUser, common.UserStatusDisabled, ErrYunshuWalletDisabled},
		} {
			require.NoError(t, db.Model(&User{}).Where("id = ?", id).Updates(map[string]any{"role": state.role, "status": state.status}).Error)
			var before User
			require.NoError(t, db.First(&before, id).Error)
			_, err := ExecuteYunshuWallet("identity", input)
			assert.ErrorIs(t, err, state.want)
			var after User
			require.NoError(t, db.First(&after, id).Error)
			assert.Equal(t, before, after)
		}
		require.NoError(t, db.Model(&User{}).Where("id = ?", id).Updates(map[string]any{"role": common.RoleCommonUser, "status": common.UserStatusEnabled}).Error)
	})

	t.Run("exact private owner search retains native matches filters and pagination", func(t *testing.T) {
		keyword := "13800000001"
		users, total, err := SearchUsersWithWorkbenchIdentity(keyword, "", nil, nil, 0, 20, owner, NewUserSortOptions("id", "asc"))
		require.NoError(t, err)
		require.Len(t, users, 2, "only the exact resolved owner plus an independent native phone match")
		assert.EqualValues(t, 2, total)
		assert.Equal(t, id, users[0].Id)
		assert.Nil(t, users[0].PhoneE164)
		for _, user := range users {
			assert.Empty(t, user.Password)
			assert.Nil(t, user.AccessToken)
		}
		page, pageTotal, err := SearchUsersWithWorkbenchIdentity(keyword, "", nil, nil, 1, 1, owner, NewUserSortOptions("id", "asc"))
		require.NoError(t, err)
		require.Len(t, page, 1)
		assert.Equal(t, total, pageTotal)
		assert.Equal(t, users[1].Id, page[0].Id)
		role, status := common.RoleCommonUser, common.UserStatusEnabled
		filtered, filteredTotal, err := SearchUsersWithWorkbenchIdentity(keyword, "default", &role, &status, 0, 20, owner)
		require.NoError(t, err)
		require.Len(t, filtered, 1)
		assert.EqualValues(t, 1, filteredTotal)
		assert.Equal(t, id, filtered[0].Id)
		_, count, err := SearchUsersWithWorkbenchIdentity("no-native-match", "", nil, nil, 0, 20, "user_10000000-0000-4000-8000-000000000099")
		require.NoError(t, err)
		assert.Zero(t, count, "an unknown owner is never resolved to another user")
		_, nativeTotal, err := SearchUsers(keyword, "", nil, nil, 0, 20)
		require.NoError(t, err)
		assert.EqualValues(t, 1, nativeTotal, "legacy search retains native matching without linking workbench owners")
		var accounts int64
		require.NoError(t, db.Model(&YunshuWalletAccount{}).Count(&accounts).Error)
		assert.EqualValues(t, 2, accounts, "search must not provision accounts")
	})
}
