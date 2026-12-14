import test from 'node:test';
import assert from 'node:assert/strict';
import { createIdentity } from './identity.mjs';

function fixture(remoteAddress = '127.0.0.1') {
  let delivered = 0;
  const identity = createIdentity({store:{maps:{records:new Map()},persist:async()=>{}},
    config:{secret:'synthetic-otp-proxy-signing-secret-000001',trustedProxyIps:['127.0.0.1'],otpBridge:{url:'http://127.0.0.1:4381/api/yunshu-video/otp/send',apiKey:'synthetic-private-bridge-key'}},
    fetchImpl:async()=>{delivered++;return Response.json({ok:true});}});
  return {get delivered(){return delivered;},async send(index, ip){
    let value;
    await identity.handle({headers:{'x-real-ip':ip},socket:{remoteAddress}},{setHeader(){}},'/api/auth/code','POST',{
      readJson:async()=>({channel:'phone',destination:'1380000'+String(index).padStart(4,'0')}),json:(_,result)=>{value=result;}});
    return value;
  }};
}

test('OTP behind trusted Nginx uses each real client IP instead of sharing a loopback hourly bucket',async()=>{
  const f=fixture();
  for(let i=0;i<20;i++)await f.send(i,'203.0.113.10');
  await assert.rejects(f.send(20,'203.0.113.10'),{code:'OTP_RATE_LIMIT'});
  assert.ok((await f.send(21,'203.0.113.11')).challengeId);
  assert.equal(f.delivered,21);
});

test('untrusted peers cannot choose fresh OTP buckets by forging X-Real-IP',async()=>{
  const f=fixture('198.51.100.20');
  for(let i=0;i<20;i++)await f.send(i,'203.0.113.'+(i+1));
  await assert.rejects(f.send(20,'203.0.113.99'),{code:'OTP_RATE_LIMIT'});
  assert.equal(f.delivered,20);
});
