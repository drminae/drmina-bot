const {test}=require('node:test');const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const net=require('node:net');const path=require('node:path');
test('server starts with mocked dependencies; authenticated profile UI; unauthenticated requests blocked',async()=>{
 const port=await new Promise((resolve,reject)=>{const s=net.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))});s.on('error',reject)});
 const server=path.resolve(__dirname,'../server.js');
 const shim="const Module=require('module');const orig=Module._load;Module._load=function(name,...args){if(name==='ffmpeg-static')return null;if(name==='@supabase/supabase-js')return {createClient(){throw Error('No real DB in smoke test')}};return orig.call(this,name,...args)};require("+JSON.stringify(server)+")";
 const child=spawn(process.execPath,['-e',shim],{env:{PATH:process.env.PATH,PORT:String(port),INBOX_USERNAME:'fake-user',INBOX_PASSWORD:'fake-password',SESSION_SECRET:'test-secret'},stdio:['ignore','pipe','pipe']});
 try{
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Server failed to start')),5000);child.stdout.on('data',d=>{if(String(d).includes('running on port')){clearTimeout(timer);resolve()}});child.on('exit',()=>{clearTimeout(timer);reject(Error('Server exited'))});});
  const base='http://127.0.0.1:'+port;
  assert.equal((await fetch(base+'/health')).status,200);
  for(const route of ['/api/inbox/profile?phone=971550000000','/api/inbox/profile-index','/contact-profile-ui.js'])assert.equal((await fetch(base+route)).status,401);
  const login=await fetch(base+'/login',{method:'POST',redirect:'manual',body:new URLSearchParams({username:'fake-user',password:'fake-password'})});assert.equal(login.status,302);
  const cookie=login.headers.get('set-cookie').split(';')[0];const headers={cookie};
  const inbox=await fetch(base+'/inbox',{headers});assert.equal(inbox.status,200);assert.match(await inbox.text(),/Contact information/);
  const script=await fetch(base+'/contact-profile-ui.js',{headers});assert.equal(script.status,200);assert.match(await script.text(),/pcRatingsFor/);
  assert.equal((await fetch(base+'/api/inbox/profile-index',{headers})).status,503);
 }finally{child.kill();}
});
