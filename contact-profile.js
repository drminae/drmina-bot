'use strict';
const crypto = require('crypto');
const TAGS = ['New patient','Follow-up','Satisfied family','Needs attention','Myobrace','Nitrous','GA','Anxious','VIP'];
const STATES = ['none','new','awaiting','contacted','resolved'];
const RELATIONS = ['','Mother','Father','Guardian','Patient','Other'];
const MAX_PHOTO = 180000;
const fail = (message,status=400) => {const e=new Error(message);e.status=status;throw e;};
function phoneOf(value) {
  const s=String(value||'').replace(/[+ ()-]/g,'');
  if(!/^[1-9]\d{9,14}$/.test(s))fail('Invalid international phone number.');
  return s;
}
function str(x,max) {
  if(typeof x!=='string'||x.length>max||/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(x))fail('Invalid or too long profile field.');
  return x.trim();
}
function list(x,max,fn) {
  if(!Array.isArray(x)||x.length>max)fail('Too many or invalid entries.');
  return x.map(fn);
}
function photo(x) {
  if(x===null||x==='')return null;
  if(typeof x!=='string'||x.length>MAX_PHOTO)fail('Photo too large. Select a smaller image.');
  const m=x.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/);
  if(!m)fail('Invalid profile photo. Use a JPEG.');
  const b=Buffer.from(m[1],'base64');
  if(b.length<4||b[0]!==255||b[1]!==216||b[b.length-2]!==255||b[b.length-1]!==217)fail('Invalid JPEG.');
  return x;
}
function sanitizeProfile(p) {
  if(!p||typeof p!=='object'||Array.isArray(p))fail('Invalid profile.');
  const relationship=str(p.relationship,20), concern=str(p.concern,20);
  if(!RELATIONS.includes(relationship)||!STATES.includes(concern))fail('Invalid relationship or concern state.');
  const patients=[...new Set(list(p.patients,20,v=>str(v,100)).filter(Boolean))];
  const tags=[...new Set(list(p.tags,20,v=>str(v,40)))];
  if(tags.some(t=>!TAGS.includes(t)))fail('Invalid tag.');
  const reminders=list(p.reminders,30,r=>{
    if(!r||typeof r!=='object')fail('Invalid reminder.');
    const id=str(r.id,64), title=str(r.title,160), date=str(r.date,10);
    if(!/^[\w-]{1,64}$/.test(id)||!title||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||typeof r.done!=='boolean')fail('Invalid reminder.');
    return {id,title,date,done:r.done};
  });
  if(new Set(reminders.map(r=>r.id)).size!==reminders.length)fail('Duplicate reminder.');
  const stars=[...new Set(list(p.stars,250,v=>str(v,300)).filter(Boolean))];
  return {parent_name:str(p.parent_name,100),relationship,patients,about:str(p.about,250),notes:str(p.notes,2000),tags,concern,reminders,stars,photo:photo(p.photo)};
}
function mayWrite(phone,env=process.env) {
  // No live patient profile collection until hospital permission is confirmed.
  return env.PC_PROFILE_REAL_DATA_ENABLED==='true'||(!!env.PC_PILOT_PHONE&&phone===env.PC_PILOT_PHONE);
}
function empty(){return {parent_name:'',relationship:'',patients:[],about:'',notes:'',tags:[],concern:'none',reminders:[],stars:[],photo:null};}
function summary(p){return {phone:p.phone,parent_name:p.parent_name,relationship:p.relationship,patients:p.patients,tags:p.tags,concern:p.concern,reminders:p.reminders,version:p.version};}
async function knownContact(db,phone) {
  const {data,error}=await db.from('messages').select('phone').eq('phone','+'+phone).limit(1);
  if(error)fail('Contact lookup unavailable.',503);
  if(!data?.length)fail('No existing inbox conversation for that number.',404);
}
async function loadProfile(db,phone) {
  const {data,error}=await db.from('pc_contact_profiles').select('*').eq('phone',phone).maybeSingle();
  if(error)fail('Profile storage unavailable.',503);
  return data||null;
}
async function saveProfile(db,phone,version,profile,actor) {
  const newVersion=crypto.randomUUID();
  const record={...profile,phone,version:newVersion,updated_at:new Date().toISOString(),updated_by:actor};
  let result;
  if(version===null)result=await db.from('pc_contact_profiles').insert(record).select('*').single();
  else {
    if(typeof version!=='string'||!/^[a-f0-9-]{36}$/i.test(version))fail('Invalid profile version.');
    result=await db.from('pc_contact_profiles').update(record).eq('phone',phone).eq('version',version).select('*').maybeSingle();
  }
  if(result.error?.code==='23505'||(!result.error&&!result.data))fail('Profile changed. Reopen it before saving.',409);
  if(result.error)fail('Profile could not be saved.',503);
  return result.data;
}
// Import by exact phone, preserving existing verified identities and other profile data.
function mergeFamilyImport(existing,input) {
  const names=list(input.patients??[],20,v=>str(v,100)).filter(Boolean);
  const parent=str(input.parent_name??'',100), relationship=str(input.relationship??'',20);
  if(!names.length&&!parent)fail('No patient or contact names supplied.');
  if(!RELATIONS.includes(relationship)||(!parent&&relationship))fail('Relationship requires an explicit contact name.');
  const current={...empty(),...(existing||{})};
  if(parent&&current.parent_name&&current.parent_name.toLowerCase()!==parent.toLowerCase())
    fail('Existing contact name differs. Review it in the profile; import did not overwrite it.',409);
  if(parent&&relationship&&current.relationship&&current.relationship!==relationship)
    fail('Existing relationship differs. Review it in the profile; import did not overwrite it.',409);
  return sanitizeProfile({...current,parent_name:current.parent_name||parent,relationship:current.relationship||relationship,
    patients:[...new Set([...current.patients,...names])]});
}
async function handle({db,request,response,url,readBody,sendJson,actor,env=process.env}) {
  try {
    if(!db)fail('Profile storage unavailable.',503);
    const method=request.method;
    if(url.pathname==='/api/inbox/profile-index'&&method==='GET') {
      // Explicit columns: don't download notes, photos or starred message content to the inbox list.
      const all=[];
      for(let i=0;i<10000;i+=500){
        const {data,error}=await db.from('pc_contact_profiles').select('phone,parent_name,relationship,patients,tags,concern,reminders,version').order('phone').range(i,i+499);
        if(error)fail('Profile index unavailable.',503);
        all.push(...data.map(summary));if(data.length<500)break;
        if(i===9500)fail('Profile index limit reached.',503);
      }
      return sendJson(response,200,{success:true,profiles:all,writeMode:env.PC_PROFILE_REAL_DATA_ENABLED==='true'?'authorised':'self-test-only'});
    }
    if(url.pathname==='/api/inbox/profile'&&method==='GET') {
      const phone=phoneOf(url.searchParams.get('phone'));await knownContact(db,phone);
      const p=await loadProfile(db,phone);
      return sendJson(response,200,{success:true,profile:p||{...empty(),phone,version:null},writable:mayWrite(phone,env)});
    }
    if(method!=='POST')fail('Method not allowed.',405);
    if(!String(request.headers['content-type']||'').startsWith('application/json'))fail('JSON required.',415);
    if(request.headers['sec-fetch-site']==='cross-site')fail('Cross-site request denied.',403);
    const b=JSON.parse(await readBody(request,300000));
    const phone=phoneOf(b.phone);
    if(!mayWrite(phone,env))fail('Profile edits are limited to the approved self-test contact until hospital data approval.',403);
    await knownContact(db,phone);
    if(url.pathname==='/api/inbox/profile-import') {
      if(b.confirm!==true)fail('Confirm authorised name import first.');
      const p=await loadProfile(db,phone);
      const merged=mergeFamilyImport(p,b);
      const saved=await saveProfile(db,phone,p?.version||null,merged,actor);
      return sendJson(response,200,{success:true,profile:summary(saved),messagesSent:0});
    }
    if(url.pathname!=='/api/inbox/profile')fail('Not found.',404);
    if(b.confirm!==true)fail('Confirm that the information is authorised for storage.');
    const saved=await saveProfile(db,phone,b.version,sanitizeProfile(b.profile),actor);
    return sendJson(response,200,{success:true,profile:saved,messagesSent:0});
  }catch(e){return sendJson(response,e.status||(e instanceof SyntaxError?400:503),{success:false,error:e.status?e.message:(e instanceof SyntaxError?'Invalid JSON.':'Profile service unavailable.')});}
}
module.exports={handle,phoneOf,sanitizeProfile,mayWrite,empty,summary,saveProfile,mergeFamilyImport};
