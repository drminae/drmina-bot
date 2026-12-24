const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ui=fs.readFileSync(path.join(__dirname,'../contact-profile-ui.js'),'utf8');
const source=ui.slice(ui.indexOf('function pcFamilyLabels('),ui.indexOf('window.pcDisplayName='));
const labels=vm.runInNewContext(source+'\npcFamilyLabels');
const {mergeFamilyImport,empty}=require('../contact-profile');
test('patient names first, confirmed parent and relationship kept separate',()=>{
 const p=labels({patientName:'Old name'},{parent_name:'  Sarah Ahmed  ',relationship:'Mother',patients:['Adam Ahmed','Layla Ahmed']});
 assert.equal(p.main,'Adam Ahmed & Layla Ahmed');
 assert.equal(p.contact,'Parent: Sarah Ahmed (Mother)');
 assert.equal(labels({},{patients:['One','Two','Three','Two']}).main,'One & Two +1');
 assert.equal(labels({},{patients:['طفل']}).main,'طفل');
 assert.equal(labels({patientName:'Saved name'},{patients:['Child']}).contact,'Saved contact: Saved name');
 assert.equal(labels({patientName:'Saved name'},{}).main,'Saved name');
 assert.equal(labels({},{parent_name:'Parent only'}).main,'Parent only');
 assert.equal(labels({patientName:' '},{patients:[]}).main,'');
 assert.equal(labels({},{parent_name:'Child',relationship:'Patient',patients:['Child']}).contact,'');
});
test('sidebar shows parent line and phone, searches both and clips long previews',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../inbox.html'),'utf8');
 assert.match(html,/contactName\?'<span class="pc-parent-line"/);
 assert.match(html,/savedName\?'<span class="pc-phone-line">'\+esc\(c.phone\)/);
 assert.match(html,/window\.pcIndex\?\.\[c\.phone\]\?\.parent_name/);
 assert.match(html,/\.conversation-list\{overflow-x:hidden\}/);
});
test('family imports can join patient and parent records using the matched contact',()=>{
 const first=mergeFamilyImport(null,{parent_name:'Sarah',relationship:'Mother'});
 assert.deepEqual(first.patients,[]);
 const second=mergeFamilyImport(first,{patients:['Adam','Layla','Adam']});
 assert.equal(second.parent_name,'Sarah');
 assert.equal(second.relationship,'Mother');
 assert.deepEqual(second.patients,['Adam','Layla']);
 const third=mergeFamilyImport({...second,notes:'Existing authorised note'},{patients:['Emma'],parent_name:'sarah',relationship:'Mother'});
 assert.deepEqual(third.patients,['Adam','Layla','Emma']);assert.equal(third.notes,'Existing authorised note');
});
test('conflicting parent, relationship and ambiguous input are rejected without changes',()=>{
 const p={...empty(),parent_name:'Sarah',relationship:'Mother',patients:['Child']};
 assert.throws(()=>mergeFamilyImport(p,{parent_name:'Carol',patients:['Other']}),{status:409});
 assert.throws(()=>mergeFamilyImport(p,{parent_name:'Sarah',relationship:'Father'}),{status:409});
 assert.throws(()=>mergeFamilyImport(p,{relationship:'Mother',patients:['Child']}),{status:400});
 assert.deepEqual(p.patients,['Child']);
});
test('CSV preview groups siblings, matches explicit WhatsApp phone, and rejects ambiguity',async()=>{
 const html=fs.readFileSync(path.join(__dirname,'../campaigns.html'),'utf8');
 const code=html.slice(html.indexOf('const $=id=>'),html.indexOf('function selectedDraftPhones()'));
 const nodes=new Map();
 function node(){return {children:[],textContent:'',innerHTML:'',disabled:false,hidden:false,addEventListener(k,fn){this[k]=fn},append(...x){this.children.push(...x)},replaceChildren(){this.children=[]}};}
 const document={getElementById(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id)},createElement:()=>node(),createTextNode:s=>s};
 const run=vm.runInNewContext(code+'\n(async text=>{await $("file").change({target:{files:[{name:"test.csv",text:async()=>text}]}});return rows;})',{document,confirm:()=>false});
 const imported=JSON.parse(JSON.stringify(await run("Mobile,WhatsApp Number,Patient Name,Parent Name,Relationship\n971550000001,971550000000,Adam,Sarah,Mother\n971550000002,971550000000,Layla,Sarah,Mother\n971550000003,971550000004,Omar,Ali,Father\n971550000005,971550000004,Emma,Other,Father\n971550000006,9.71550000009e+11,Test,Sarah,Mother")));
 assert.equal(imported[0].phone,'971550000000');
 assert.deepEqual(imported[0].linkedNames,['Adam','Layla']);
 assert.deepEqual(imported[0].parentNames,['Sarah']);
 assert.equal(imported[0].nameLinkSafe,true);
 assert.equal(imported[1].nameLinkSafe,false);
 assert.equal(imported[2].nameLinkSafe,false);
 const noExplicit=JSON.parse(JSON.stringify(await run("Mobile,Parent Phone,Patient Name,Parent Name\n971550000001,971550000002,Adam,Sarah")));
 assert.equal(noExplicit[0].nameLinkSafe,false);
 const collision=JSON.parse(JSON.stringify(await run("WhatsApp Number,Patient Name,Parent Name\n971550000000,Adam,Sarah\n9.7155e+11,Wrong,Sarah")));
 assert.equal(collision[0].nameLinkSafe,false);
});
