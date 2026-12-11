const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");

function load(relative, mocks, env = {}) {
  const filename = path.resolve(__dirname, "..", relative);
  const mod = { exports: {} };
  const actualRequire = createRequire(filename);
  vm.runInNewContext(fs.readFileSync(filename, "utf8"), {
    module: mod, exports: mod.exports,
    require: name => Object.hasOwn(mocks, name) ? mocks[name] : actualRequire(name),
    process: { env }, console, Buffer, Date, Map,
  }, { filename });
  return mod.exports;
}
function harness(overrides = {}) {
  const events = { issued: [], sessions: [], revoked: 0 };
  const sec = { id: "admin-row", adminEmail: "admin@example.com", mfaEmail: "", mfaEmailVerified: false,
    emailOtpEnabled: false, totpEnabled: false, totpLastStep: 0, failedLogins: 0,
    async update(values) { Object.assign(this, values); return this; }, async reload() {}, ...overrides };
  const AdminSecurity = {
    async findOrCreate(options) { events.defaults = options.defaults; return [sec]; },
    async update(values) { Object.assign(sec, values); return [1]; },
    async increment() { sec.failedLogins++; },
  };
  const codes = {
    maskEmail: value => value,
    async issueCode(data) { events.issued.push(data); return { id: "code-id" }; },
    async consumeCode(data) { if (data.code !== "123456") return null; return { meta: { newEmail: "chosen@example.com", sessionId: "session-one" } }; },
  };
  const sessions = {
    async createSession(...args) { events.sessions.push(args); },
    baseCookie: () => ({}), signPurpose: () => "challenge",
    verifyPurpose: () => ({ sub: sec.adminEmail, otpId: "code-id", methods: { email: true } }),
    async listSessions() { return []; }, async revokeAll() { events.revoked++; },
  };
  const mocks = {
    "../../models": { AdminSecurity },
    "../../security/crypto": { safeEqual: (a,b) => a === b, decrypt: v => v, encrypt: v => v },
    "../../security/codes": codes,
    "../../security/sessions": sessions,
    "../../security/totp": { verify: (_secret, code) => code === "222222" ? 10 : null, generateSecret: () => "test-secret", otpauthUri: () => "otpauth://test" },
    qrcode: { toDataURL: async () => "data:image/png;base64,test" },
  };
  const auth = load("controllers/AdminAuthController/AdminAuth.js", mocks, { ADMIN_EMAIL: sec.adminEmail, ADMIN_PASSWORD: "test-password" });
  const security = load("controllers/AdminAuthController/AdminSecurity.js", { ...mocks, "./AdminAuth": auth }, { ADMIN_EMAIL: sec.adminEmail });
  async function invoke(handler, body, extra = {}) {
    const req = { body, ip: "127.0.0.1", cookies: {}, admin: { sid: "session-one" }, ...extra };
    const res = { statusCode: 200, status(n) { this.statusCode=n; return this; }, json(data) { this.body=data; return this; }, cookie() {}, clearCookie() {}, setHeader() {} };
    await handler(req, res); return res;
  }
  return { sec, auth, security, events, invoke };
}

test("fresh admin signs in with password, without any email or MFA challenge", async () => {
  const h=harness(); const r=await h.invoke(h.auth.adminLogin,{email:"admin@example.com",password:"test-password"});
  assert.equal(r.body.mfaRequired,false); assert.equal(h.events.sessions.length,1); assert.equal(h.events.issued.length,0);
  assert.equal(h.events.defaults.emailOtpEnabled,false); assert.equal(h.events.defaults.mfaEmailVerified,false);
});
test("legacy automatically enabled email remains off until explicitly verified",async()=>{
  const h=harness({emailOtpEnabled:true,mfaEmail:"admin@example.com",mfaEmailVerified:undefined});
  const r=await h.invoke(h.auth.adminLogin,{email:"admin@example.com",password:"test-password"});
  assert.equal(r.body.mfaRequired,false); assert.equal(h.events.issued.length,0);
});
test("incorrect password cannot create a session even with OTP off",async()=>{
  const h=harness(); const r=await h.invoke(h.auth.adminLogin,{email:"admin@example.com",password:"incorrect"});
  assert.equal(r.statusCode,401);assert.equal(h.events.sessions.length,0);
});
test("enabled email sends only to the verified destination and gates session creation",async()=>{
  const h=harness({emailOtpEnabled:true,mfaEmailVerified:true,mfaEmail:"chosen@example.com"});
  const r=await h.invoke(h.auth.adminLogin,{email:"admin@example.com",password:"test-password"});
  assert.equal(r.body.mfaRequired,true);assert.equal(h.events.issued[0].sentTo,"chosen@example.com");assert.equal(h.events.sessions.length,0);
  const wrong=await h.invoke(h.auth.adminVerifyLogin,{emailCode:"000000"});assert.equal(wrong.statusCode,401);assert.equal(h.events.sessions.length,0);
  await h.invoke(h.auth.adminVerifyLogin,{emailCode:"123456"});assert.equal(h.events.sessions.length,1);
});
test("TOTP remains required when email is off",async()=>{
  const h=harness({totpEnabled:true,totpSecretEnc:"test-secret"});
  const r=await h.invoke(h.auth.adminLogin,{email:"admin@example.com",password:"test-password"});
  assert.equal(r.body.mfaRequired,true);assert.equal(r.body.methods.email,false);assert.equal(h.events.issued.length,0);
  assert.equal((await h.invoke(h.auth.adminVerifyLogin,{})).statusCode,401);
  await h.invoke(h.auth.adminVerifyLogin,{totpCode:"222222"});assert.equal(h.events.sessions.length,1);
});
test("both enabled factors must pass",async()=>{
  const h=harness({emailOtpEnabled:true,mfaEmailVerified:true,totpEnabled:true,totpSecretEnc:"test-secret"});
  assert.equal((await h.invoke(h.auth.adminVerifyLogin,{emailCode:"123456"})).statusCode,401);
  assert.equal(h.events.sessions.length,0);
  assert.equal((await h.invoke(h.auth.adminVerifyLogin,{emailCode:"123456",totpCode:"222222"})).statusCode,200);
});
test("old challenges cannot sign in after all factors are turned off",async()=>{
  const h=harness();assert.equal((await h.invoke(h.auth.adminVerifyLogin,{})).statusCode,401);assert.equal(h.events.sessions.length,0);
});
test("first email setup requires password, sends to chosen address and stays off after confirmation",async()=>{
  const h=harness();
  await h.invoke(h.security.requestSecurityCode,{purpose:"change_mfa_email"});assert.equal(h.events.issued.length,0);
  assert.equal((await h.invoke(h.security.startMfaEmailChange,{newEmail:"chosen@example.com",password:"wrong"})).statusCode,401);
  const r=await h.invoke(h.security.startMfaEmailChange,{newEmail:"chosen@example.com",password:"test-password"});
  assert.equal(r.statusCode,200);assert.equal(h.events.issued[0].sentTo,"chosen@example.com");assert.equal(h.sec.mfaEmailVerified,false);
  assert.equal((await h.invoke(h.security.confirmMfaEmailChange,{code:"000000"})).statusCode,401);
  assert.equal((await h.invoke(h.security.confirmMfaEmailChange,{code:"123456"},{admin:{sid:"other-session"}})).statusCode,401);
  await h.invoke(h.security.confirmMfaEmailChange,{code:"123456"});assert.equal(h.sec.mfaEmail,"chosen@example.com");assert.equal(h.sec.mfaEmailVerified,true);assert.equal(h.sec.emailOtpEnabled,false);
  await h.invoke(h.security.setEmailOtp,{enabled:true,password:"test-password"});assert.equal(h.sec.emailOtpEnabled,true);
});
test("email cannot be enabled before verification or without password",async()=>{
  const h=harness();assert.equal((await h.invoke(h.security.setEmailOtp,{enabled:true,password:"test-password"})).statusCode,400);
  h.sec.mfaEmailVerified=true;assert.equal((await h.invoke(h.security.setEmailOtp,{enabled:true})).statusCode,400);
  assert.equal(h.sec.emailOtpEnabled,false);
});
test("enabled email protects settings and can be turned off without setting up TOTP",async()=>{
  const h=harness({emailOtpEnabled:true,mfaEmailVerified:true,mfaEmail:"chosen@example.com"});
  await h.invoke(h.security.requestSecurityCode,{purpose:"toggle_email_otp"});assert.equal(h.events.issued[0].sentTo,"chosen@example.com");
  assert.equal((await h.invoke(h.security.setEmailOtp,{enabled:false,password:"test-password"})).statusCode,401);
  await h.invoke(h.security.setEmailOtp,{enabled:false,password:"test-password",code:"123456"});assert.equal(h.sec.emailOtpEnabled,false);
});
test("TOTP setup works without email and disabling it does not enable email",async()=>{
  const h=harness();assert.equal((await h.invoke(h.security.startTotpSetup,{password:"test-password"})).statusCode,200);
  await h.invoke(h.security.confirmTotpSetup,{totpCode:"222222"});assert.equal(h.sec.totpEnabled,true);
  await h.invoke(h.security.disableTotp,{password:"test-password",totpCode:"222222"});assert.equal(h.sec.totpEnabled,false);assert.equal(h.sec.emailOtpEnabled,false);
});
test("additive migration runs once and preserves subsequent settings",async()=>{
  const migrate=require("../migrations/20261211-admin-email-opt-in");let added=0;let columns={};
  const query={describeTable:async()=>columns,addColumn:async(_table,name,definition)=>{assert.equal(definition.defaultValue,false);columns[name]={};added++;}};
  const db={getQueryInterface:()=>query};await migrate(db);await migrate(db);assert.equal(added,1);
});
