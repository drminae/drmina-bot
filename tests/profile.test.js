const {test}=require('node:test');
const assert=require('node:assert/strict');
const {sanitizeProfile,empty,mayWrite,phoneOf,saveProfile,handle}=require('../contact-profile');
test('valid names including Arabic and deduped children',()=>{const p=sanitizeProfile({...empty(),parent_name:'Test Parent',relationship:'Mother',patients:['طفل','Mina','Mina']});assert.deepEqual(p.patients,['طفل','Mina']);});
test('validation rejects malformed photos, notes, task dates, tags',()=>{
 for(const p of [{photo:'https://example.com/x'},{notes:'x'.repeat(2001)},{tags:['unknown']},{reminders:[{id:'x',title:'test',date:'2026-02-31',done:false}]}])assert.throws(()=>sanitizeProfile({...empty(),...p}));
});
test('phone validation and self-test gate',()=>{assert.equal(phoneOf('+971 55 000 0000'),'971550000000');assert.throws(()=>phoneOf('9.71E11'));assert.equal(mayWrite('971550000000',{}),false);assert.equal(mayWrite('971550000000',{PC_PILOT_PHONE:'971550000000'}),true);assert.equal(mayWrite('971550000001',{PC_PILOT_PHONE:'971550000000'}),false);});
test('stale profile version rejected',async()=>{const chain={update(){return this},eq(){return this},select(){return this},maybeSingle:async()=>({data:null,error:null})};await assert.rejects(saveProfile({from:()=>chain},'971550000000','a'.repeat(36),empty(),'tester'),{status:409});});
test('profile import and save blocked before any database access for real contact',async()=>{
 for(const path of ['/api/inbox/profile','/api/inbox/profile-import']){
 let status,body;await handle({db:{from:()=>assert.fail('DB touched')},request:{method:'POST',headers:{'content-type':'application/json'}},response:{},url:new URL('http://localhost'+path),readBody:async()=>JSON.stringify({phone:'971550000001',confirm:true}),sendJson:(r,s,b)=>{status=s;body=b},actor:'test',env:{PC_PILOT_PHONE:'971550000000'}});assert.equal(status,403);assert.equal(body.success,false);
 }
});
test('profile save only updates profile table and audit handled by migration',async()=>{
 const profile=empty(),phone='971550000000';let record, status;const chain={select(){return this},eq(){return this},limit:async()=>({data:[{phone:'+'+phone}]}),insert(r){record=r;return this},single:async()=>({data:record})};
 await handle({db:{from:t=>{assert.ok(['messages','pc_contact_profiles'].includes(t));return chain}},request:{method:'POST',headers:{'content-type':'application/json'}},response:{},url:new URL('http://localhost/api/inbox/profile'),readBody:async()=>JSON.stringify({phone,confirm:true,version:null,profile}),sendJson:(r,s,b)=>{status=s;assert.equal(b.messagesSent,0)},actor:'test',env:{PC_PILOT_PHONE:phone}});
 assert.equal(status,200);assert.equal(record.updated_by,'test');
});
