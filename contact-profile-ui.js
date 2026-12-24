/* Contact management: no automatic message transport or third-party data transmission. */
(() => {
'use strict';
const byId=id=>document.getElementById(id);
const index=window.pcIndex=Object.create(null);
let active=null, activePhone=null, writable=false, requestId=0, dirty=false, starMode=false, indexLoaded=false,indexAt=0;
const current=()=>state.conversations.find(c=>c.phone===state.selectedPhone);
const day=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dubai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const fmtDate=value=>{const d=dt(value);return d?d.toLocaleString('en-GB',{timeZone:'Asia/Dubai',dateStyle:'medium',timeStyle:'short'}):'Date unavailable'};
const messageKey=m=>{if(m.whatsapp_message_id)return m.whatsapp_message_id;let h=2166136261;for(const c of String(m.message||''))h=Math.imul(h^c.charCodeAt(0),16777619);return 'local:'+String(m.created_timestamp||'')+':'+String(m.direction||'')+':'+(h>>>0).toString(16);};
window.pcMessageKey=messageKey;
window.pcRatingsFor=function(messages) {
  const seen=new Set();
  return [...messages].filter(m=>m.direction==='incoming'&&/^[1-5]$/.test(String(m.message||'').trim())&&Number(m.rating)===Number(String(m.message).trim()))
    .sort((a,b)=>(dt(b.created_timestamp)?.getTime()||0)-(dt(a.created_timestamp)?.getTime()||0))
    .filter(m=>{const k=messageKey(m);if(seen.has(k))return false;seen.add(k);return true;});
};
// Linked patients are the primary inbox label; a contact's identity stays separate.
function pcFamilyLabels(c,p) {
  const parent=String(p?.parent_name||'').trim(), saved=String(c?.patientName||'').trim();
  const patients=[...new Set((Array.isArray(p?.patients)?p.patients:[]).map(x=>String(x||'').trim()).filter(Boolean))];
  const relationship=String(p?.relationship||'').trim();
  const main=patients.length?patients.slice(0,2).join(' & ')+(patients.length>2?' +'+(patients.length-2):''):(parent||saved);
  let contact='';
  if(parent&&patients.length){
    if(relationship==='Patient'&&patients.length===1&&parent===patients[0])contact='';
    else if(['Mother','Father','Guardian'].includes(relationship))contact='Parent: '+parent+' ('+relationship+')';
    else contact='Contact: '+parent+(relationship?' ('+relationship+')':'');
  }else if(!parent&&saved&&patients.length&&!patients.includes(saved))contact='Saved contact: '+saved;
  return {main,contact,patients,relationship};
}
function pcResolveName(c,p){return pcFamilyLabels(c,p).main;}
window.pcDisplayName=c=>pcResolveName(c,index[c.phone]);
window.pcFamilyLabels=c=>pcFamilyLabels(c,index[c.phone]);
window.pcLinkedCount=c=>pcFamilyLabels(c,index[c.phone]).patients.length;
window.pcHasConcern=c=>{const v=index[c.phone]?.concern||'none';return ['new','awaiting','contacted'].includes(v)||(v==='none'&&!!c.rating&&c.rating<=3)};
window.pcHasFollowup=c=>!!index[c.phone]?.reminders?.some(r=>!r.done)||index[c.phone]?.tags?.includes('Follow-up')||window.pcHasConcern(c);
async function api(url,body) {
  const opts={credentials:'same-origin',cache:'no-store'};
  if(body!==undefined)Object.assign(opts,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const r=await fetch(url,opts);if(r.status===401){location='/login';throw Error('Please log in.');}
  const j=await r.json();if(!r.ok||!j.success)throw Error(j.error||'Request failed');return j;
}
window.pcLoadIndex=async function(){
  if(Date.now()-indexAt<12000)return;indexAt=Date.now();
  try{const j=await api('/api/inbox/profile-index');Object.keys(index).forEach(k=>delete index[k]);j.profiles.forEach(p=>index['+'+p.phone]=p);indexLoaded=true;}
  catch(e){indexLoaded=false;byId('pcDueCount').textContent=' (profile index unavailable)';}
  updateDue();
};
function updateDue(){
  if(!indexLoaded)return;
  const due=Object.values(index).flatMap(p=>p.reminders||[]).filter(r=>!r.done&&r.date<=day()).length;
  byId('pcDueCount').textContent=due?' · '+due+' due':'';
}
function entry(text,sub){
  const el=document.createElement('div');el.className='pc-entry';el.append(document.createTextNode(text));
  if(sub){const small=document.createElement('small');small.textContent=sub;el.append(small);}return el;
}
function fill(container,items,empty){container.replaceChildren();items.forEach(item=>container.append(item));if(!items.length)container.append(entry(empty));}
function renderAvatar(el,photoValue,fallback){el.textContent=fallback;if(photoValue&&/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photoValue)){const img=document.createElement('img');img.alt='Local contact photo';img.src=photoValue;el.replaceChildren(img);}}
function setEditable(flag){
  writable=flag;
  for(const id of ['pcParent','pcRelation','pcPatients','pcAbout','pcConcern','pcReminderTitle','pcReminderDate','pcReminderAdd','pcPhotoChoose','pcPhotoRemove','profileNotes','pcConfirm','profileSave'])byId(id).disabled=!flag;
  profileTags.querySelectorAll('button').forEach(b=>b.disabled=!flag);
  if(!flag)profileSave.disabled=true;
}
function setDirty(){if(writable){dirty=true;profileSave.disabled=!byId('pcConfirm').checked;}}
function renderReminders(){
  const items=(active?.reminders||[]).sort((a,b)=>a.date.localeCompare(b.date)).map(r=>{
    const e=entry(r.title,(r.done?'Completed':r.date<=day()?'Due':'Scheduled')+' · '+r.date);
    const box=document.createElement('input');box.type='checkbox';box.checked=r.done;box.disabled=!writable;box.setAttribute('aria-label','Mark '+r.title+' completed');
    box.onchange=()=>{r.done=box.checked;setDirty();renderReminders()};e.prepend(box,document.createTextNode(' '));
    if(writable){const remove=document.createElement('button');remove.type='button';remove.textContent='Remove';remove.onclick=()=>{active.reminders=active.reminders.filter(v=>v.id!==r.id);setDirty();renderReminders()};e.append(remove);}return e;
  });fill(byId('pcReminders'),items,'No follow-ups recorded.');
}
function showMessage(m){
  const c=current();if(!c)return;
  const key=messageKey(m);
  const el=[...msgBox.querySelectorAll('.bubble')].find(b=>b.dataset.pcKey===key);
  if(!el)return showToast('Message is outside the loaded window.');
  if(innerWidth<1100)closeProfile();
  el.scrollIntoView({behavior:'smooth',block:'center'});el.classList.add('pc-selected-message');setTimeout(()=>el.classList.remove('pc-selected-message'),2200);
}
function messageEntry(m){const el=entry(mediaPreviewText(m.message||'Message').slice(0,300),fmtDate(m.created_timestamp));const btn=document.createElement('button');btn.type='button';btn.textContent='View in chat';btn.onclick=()=>showMessage(m);el.append(btn);return el;}
function renderConversationTools(){
  const c=current();if(!c)return;
  const ratings=window.pcRatingsFor(c.messages);
  profileRating.textContent=ratings.length?ratings[0].rating+'/5':'Not rated';profileMessages.textContent=c.messages.length;
  profileRating.className=ratings.length?(ratings[0].rating>=4?'pc-rating-good':ratings[0].rating===3?'pc-rating-mid':'pc-rating-low'):'';
  fill(byId('pcRatings'),ratings.map(m=>entry('★'.repeat(m.rating)+'☆'.repeat(5-m.rating)+' · '+m.rating+'/5',fmtDate(m.created_timestamp))),'No rating in the loaded history.');
  byId('pcConcernHint').textContent=c.rating&&c.rating<=3?'Latest feedback suggests a service follow-up. Confirm status manually.':'Track service concerns; not a clinical triage score.';
  const q=byId('pcChatSearch').value.trim().toLowerCase();
  fill(byId('pcChatMatches'),q?c.messages.filter(m=>mediaPreviewText(m.message).toLowerCase().includes(q)).reverse().slice(0,50).map(messageEntry):[],q?'No matching messages.':'Enter a search term.');
  const media=[];
  c.messages.forEach(m=>{
    const parsed=parseMediaMessage(m.message);
    if(parsed){const e=entry(parsed.filename||parsed.mediaType,fmtDate(m.created_timestamp));const link=document.createElement('a');link.href=mediaUrl(parsed,true);link.textContent='Download';e.append(link);media.push(e);}
    else{for(const url of (String(m.message||'').match(/https?:\/\/[^\s<>"']+/g)||[]).slice(0,10)){
      try{const u=new URL(url);if(!['http:','https:'].includes(u.protocol))continue;const e=entry(u.hostname,fmtDate(m.created_timestamp));const a=document.createElement('a');a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent='Open shared link';e.append(a);media.push(e);}catch{}
    }}
  });
  fill(byId('pcMedia'),media.reverse(),'No shared files or links in the loaded history.');byId('pcMediaCount').textContent='('+media.length+')';
  const stars=new Set(active?.stars||[]);const starred=c.messages.filter(m=>stars.has(messageKey(m)));
  fill(byId('pcStars'),starred.reverse().map(m=>{const e=messageEntry(m);if(writable){const b=document.createElement('button');b.type='button';b.textContent='Unstar';b.onclick=()=>{active.stars=active.stars.filter(k=>k!==messageKey(m));setDirty();renderConversationTools()};e.append(b)}return e;}),'No starred messages in the loaded history.');
  byId('pcStarCount').textContent='('+stars.size+')';
  msgBox.querySelectorAll('.bubble').forEach(b=>b.classList.toggle('pc-starred',stars.has(b.dataset.pcKey)));
}
function populate(p){
  const c=current();if(!c)return;
  const name=pcResolveName(c,p)||c.phone;
  profileName.textContent=name;profilePhone.textContent=c.phone;
  renderAvatar(profileAvatar,p.photo,initials(c));renderAvatar(chatAvatar,p.photo,initials(c));
  byId('pcParent').value=p.parent_name||'';byId('pcRelation').value=p.relationship||'';byId('pcPatients').value=(p.patients||[]).join('\n');
  byId('pcAbout').value=p.about||'';byId('pcConcern').value=p.concern||'none';profileNotes.value=p.notes||'';
  profileTags.querySelectorAll('button').forEach(b=>b.classList.toggle('active',(p.tags||[]).includes(b.dataset.tag)));
  byId('pcConfirm').checked=false;byId('pcReminderTitle').value='';byId('pcReminderDate').value=day();byId('pcChatSearch').value='';
  renderReminders();renderConversationTools();
}
window.pcOpenProfile=async()=>{
  const c=current();if(!c)return;
  if(profileDrawer.classList.contains('open')&&activePhone===c.phone&&active)return;
  const id=++requestId;activePhone=c.phone;active=null;dirty=false;setEditable(false);
  // No residual contact details while a different profile is loading.
  populate({patients:[],tags:[],reminders:[],stars:[]});
  profileDrawer.classList.add('open');profileOverlay.classList.add('open');app.classList.add('pc-profile-open');profileDrawer.inert=false;profileDrawer.setAttribute('aria-hidden','false');
  byId('pcProfileStatus').textContent='Loading contact information…';loadConsentPreferences(c.phone);
  try{const j=await api('/api/inbox/profile?phone='+encodeURIComponent(c.phone));if(id!==requestId||c.phone!==state.selectedPhone||!profileDrawer.classList.contains('open'))return;
    active=j.profile;setEditable(j.writable);populate(active);profileSave.disabled=true;
    byId('pcProfileStatus').textContent=j.writable?'Editable profile. Save only authorised details.':'Read-only until hospital data approval. The approved self-test contact can be edited.';
  }catch(e){if(id===requestId){byId('pcProfileStatus').textContent=e.message;setEditable(false);}}
};
window.pcSaveProfile=async()=>{
  if(!active||!writable||!dirty||!byId('pcConfirm').checked||activePhone!==state.selectedPhone)return;
  const ph=activePhone,id=requestId;
  const payload={parent_name:byId('pcParent').value,relationship:byId('pcRelation').value,patients:byId('pcPatients').value.split(/\n/).map(x=>x.trim()).filter(Boolean),
    about:byId('pcAbout').value,notes:profileNotes.value,tags:[...profileTags.querySelectorAll('.active')].map(b=>b.dataset.tag),concern:byId('pcConcern').value,reminders:active.reminders,stars:active.stars,photo:active.photo};
  setEditable(false);profileSave.disabled=true;profileSave.textContent='Saving…';
  try{const j=await api('/api/inbox/profile',{phone:ph,version:active.version,profile:payload,confirm:true});index[ph]=j.profile;updateDue();renderList();if(id===requestId&&ph===state.selectedPhone){active=j.profile;setEditable(true);dirty=false;populate(active);profileSave.disabled=true;chatPhone.textContent=window.pcDisplayName(current())||ph;byId('pcProfileStatus').textContent='Profile saved. No message sent.';}showToast('Contact information saved');}
  catch(e){if(id===requestId){setEditable(true);byId('pcProfileStatus').textContent=e.message;profileSave.disabled=false;}}
  finally{profileSave.textContent='Save profile';}
};
window.pcResetSelection=()=>{requestId++;active=null;activePhone=null;writable=false;dirty=false;starMode=false;msgBox.classList.remove('pc-star-mode');byId('pcStarCurrent').textContent='Star a message';};
window.pcToggleStar=async key=>{
  if(!key||!current())return;
  await window.pcOpenProfile();
  if(!active||!writable||activePhone!==state.selectedPhone)return showToast('Starred-message editing is restricted to authorised profiles.');
  const stars=new Set(active.stars||[]);
  if(stars.has(key))stars.delete(key);else stars.add(key);
  active.stars=[...stars];setDirty();renderConversationTools();showToast('Star changed — confirm and save the profile.');
};
app.append(profileDrawer);
chatAvatar.onclick=()=>window.pcOpenProfile();chatPhone.onclick=()=>window.pcOpenProfile();chatPhone.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();window.pcOpenProfile();}};
profileClose.onclick=()=>{if(dirty&&!confirm('Discard unsaved profile changes?'))return;closeProfile();window.pcResetSelection();};
profileOverlay.onclick=profileClose.onclick;
profileTags.addEventListener('click',()=>setDirty());
for(const id of ['pcParent','pcRelation','pcPatients','pcAbout','pcConcern','profileNotes'])byId(id).addEventListener('input',setDirty);
byId('pcConfirm').onchange=()=>{profileSave.disabled=!writable||!dirty||!byId('pcConfirm').checked;};
byId('pcChatSearch').oninput=renderConversationTools;
byId('pcReminderAdd').onclick=()=>{
  if(!writable||!active)return;const title=byId('pcReminderTitle').value.trim(),date=byId('pcReminderDate').value;
  if(!title||!date)return showToast('Enter the follow-up task and date.');
  if(active.reminders.length>=30)return showToast('Maximum of 30 reminders.');
  active.reminders.push({id:crypto.randomUUID(),title,date,done:false});byId('pcReminderTitle').value='';setDirty();renderReminders();
};
byId('pcPhotoChoose').onclick=()=>byId('pcPhotoFile').click();
byId('pcPhotoRemove').onclick=()=>{if(active&&writable){active.photo=null;renderAvatar(profileAvatar,null,initials(current()));setDirty();}};
byId('pcPhotoFile').onchange=async e=>{
  const f=e.target.files[0],id=requestId;e.target.value='';
  if(!f||!active||!writable)return;
  if(f.size>10000000||!['image/jpeg','image/png','image/webp'].includes(f.type))return showToast('Select a JPEG, PNG or WebP under 10 MB.');
  try{const bitmap=await createImageBitmap(f),canvas=document.createElement('canvas');const n=320;canvas.width=canvas.height=n;const ctx=canvas.getContext('2d'),size=Math.min(bitmap.width,bitmap.height);ctx.fillStyle='#fff';ctx.fillRect(0,0,n,n);ctx.drawImage(bitmap,(bitmap.width-size)/2,(bitmap.height-size)/2,size,size,0,0,n,n);bitmap.close();if(id!==requestId||!active||!writable)return;active.photo=canvas.toDataURL('image/jpeg',.78);renderAvatar(profileAvatar,active.photo,initials(current()));setDirty();}catch{showToast('Could not read image.');}
};
function refreshSelected(){const c=current();byId('pcDraftOpen').disabled=!c;byId('pcStarCurrent').disabled=!c;if(c&&profileDrawer.classList.contains('open')&&activePhone===c.phone)renderConversationTools();}
const oldSelect=select;select=function(phone){if(dirty&&phone!==state.selectedPhone&&!confirm('Discard unsaved profile changes?'))return;oldSelect(phone);refreshSelected();};
const oldRender=renderMessages;renderMessages=function(messages){oldRender(messages);if(activePhone===state.selectedPhone&&active?.photo)renderAvatar(chatAvatar,active.photo,initials(current()));if(activePhone===state.selectedPhone&&active?.stars)msgBox.querySelectorAll('.bubble').forEach(b=>b.classList.toggle('pc-starred',active.stars.includes(b.dataset.pcKey)));if(profileDrawer.classList.contains('open'))refreshSelected();};
byId('pcStarCurrent').onclick=()=>{starMode=!starMode;msgBox.classList.toggle('pc-star-mode',starMode);byId('pcStarCurrent').textContent=starMode?'Choose a message (cancel)':'Star a message';};
msgBox.addEventListener('click',e=>{if(!starMode)return;const b=e.target.closest('.bubble');if(!b)return;e.preventDefault();e.stopImmediatePropagation();starMode=false;msgBox.classList.remove('pc-star-mode');byId('pcStarCurrent').textContent='Star a message';window.pcToggleStar(b.dataset.pcKey);},true);
function openTask(phone){byId('pcOverviewModal').classList.remove('open');select(phone);window.pcOpenProfile();}
byId('pcOverview').onclick=()=>{
  const cs=state.conversations,rated=cs.filter(c=>c.rating),n=rated.length,avg=n? (rated.reduce((a,c)=>a+c.rating,0)/n).toFixed(1):'—',good=rated.filter(c=>c.rating>=4).length;
  byId('pcOverviewScope').textContent='Latest rating per contact in '+state.messages.length+' loaded messages. Not a clinical care score.'+(indexLoaded?'':' Profile index unavailable; reminder counts may be incomplete.');
  const metrics=[['Average rating',avg==='—'?avg:avg+'/5'],['Rated contacts',n],['Satisfied contacts',n?Math.round(good/n*100)+'%':'—'],['Open concerns',cs.filter(window.pcHasConcern).length]];
  byId('pcStats').replaceChildren(...metrics.map(([label,value])=>{const el=entry(label);el.className='pc-metric';const b=document.createElement('strong');b.textContent=value;el.prepend(b);return el;}));
  byId('pcDistribution').replaceChildren(...[5,4,3,2,1].map(r=>{const count=rated.filter(c=>c.rating===r).length;const el=document.createElement('div');el.className='pc-dist-row';el.innerHTML='<span>'+r+' ★</span><span class="pc-dist-track"><i style="width:'+(n?100*count/n:0)+'%"></i></span><span>'+count+'</span>';return el;}));
  const tasks=[];for(const c of cs){const p=index[c.phone],name=window.pcDisplayName(c)||c.phone;
    if(window.pcHasConcern(c))tasks.push({phone:c.phone,title:name+' · Service concern',sub:p?.concern&&p.concern!=='none'?p.concern:'Latest rating '+c.rating+'/5',date:'0000'});
    for(const r of p?.reminders||[])if(!r.done)tasks.push({phone:c.phone,title:name+' · '+r.title,sub:(r.date<=day()?'Due · ':'Scheduled · ')+r.date,date:r.date});
  }
  tasks.sort((a,b)=>a.date.localeCompare(b.date));
  fill(byId('pcTasks'),tasks.map(t=>{const el=entry(t.title,t.sub),b=document.createElement('button');b.textContent='Open contact';b.onclick=()=>openTask(t.phone);el.append(b);return el;}),'No open follow-ups in the loaded inbox.');
  byId('pcOverviewModal').classList.add('open');
};
byId('pcOverviewClose').onclick=()=>byId('pcOverviewModal').classList.remove('open');
const replies={
en:{ack:'Hello{name}, thank you for your message. We will get back to you as soon as possible.',follow:'Hello{name}, we wanted to check in after your recent visit. Please let us know how things are going.',appointment:'Hello{name}, thank you for contacting us. Please let us know your preferred appointment dates and times.',concern:'Hello{name}, thank you for letting us know. I am sorry to hear about your experience. We would like to understand your concern and follow up with you.',instructions:'Hello{name}, [insert the instructions approved by the treating clinician before sending].'},
ar:{ack:'مرحباً{name}، شكراً لتواصلكم معنا. سنرد عليكم في أقرب وقت ممكن.',follow:'مرحباً{name}، نود الاطمئنان عليكم بعد الزيارة الأخيرة. يرجى إخبارنا كيف تسير الأمور.',appointment:'مرحباً{name}، شكراً لتواصلكم. يرجى إعلامنا بالأوقات المناسبة للموعد.',concern:'مرحباً{name}، شكراً لإبلاغنا. نأسف لتجربتكم ونود فهم ملاحظاتكم ومتابعتها معكم.',instructions:'مرحباً{name}، [أضف تعليمات الطبيب المعتمدة قبل الإرسال].'}};
let draftPhone=null;
function draftText(){const c=current(),p=c&&index[c.phone],name=p?.parent_name||'';byId('pcDraftText').value=replies[byId('pcDraftLang').value][byId('pcDraftType').value].replace('{name}',name?' '+name.split(/\s+/)[0]:'');}
byId('pcDraftOpen').onclick=()=>{const c=current();if(!c)return;draftPhone=c.phone;draftText();const incoming=c.messages.filter(m=>m.direction==='incoming');fill(byId('pcBrief'),[entry('Latest rating: '+(c.rating?c.rating+'/5':'Not recorded'),'Unread: '+c.unreadCount),...incoming.slice(-3).reverse().map(m=>entry(mediaPreviewText(m.message||'').slice(0,300),fmtDate(m.created_timestamp)))],'No conversation');byId('pcDraftModal').classList.add('open');};
byId('pcDraftLang').onchange=byId('pcDraftType').onchange=draftText;
byId('pcDraftClose').onclick=()=>byId('pcDraftModal').classList.remove('open');
byId('pcDraftUse').onclick=()=>{if(draftPhone!==state.selectedPhone)return showToast('Contact changed. Reopen draft assistance.');if(!byId('pcDraftText').value.trim())return;if(reply.value.trim()&&!confirm('Replace current reply draft?'))return;reply.value=byId('pcDraftText').value;reply.dispatchEvent(new Event('input'));byId('pcDraftModal').classList.remove('open');reply.focus();showToast('Draft inserted — review before sending.');};
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(byId('pcDraftModal').classList.contains('open'))byId('pcDraftClose').click();else if(byId('pcOverviewModal').classList.contains('open'))byId('pcOverviewClose').click();else if(profileDrawer.classList.contains('open'))profileClose.click();}});
refreshSelected();
})();
