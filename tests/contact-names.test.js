const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ui=fs.readFileSync(path.join(__dirname,'../contact-profile-ui.js'),'utf8');
const source=ui.slice(ui.indexOf('function pcResolveName('),ui.indexOf('window.pcDisplayName='));
const resolve=vm.runInNewContext(source+'\npcResolveName');
test('explicit contact names take precedence, then saved and linked names',()=>{
 assert.equal(resolve({patientName:'Old name'},{parent_name:'  Parent name  ',patients:['Child']}),'Parent name');
 assert.equal(resolve({patientName:'Saved name'},{patients:['Child']}),'Saved name');
 assert.equal(resolve({},{patients:['Child One','Child Two','Child One']}),'Child One +1');
 assert.equal(resolve({},{patients:['طفل']}),'طفل');
 assert.equal(resolve({patientName:' '},{patients:[]}), '');
});
test('sidebar preserves a phone subline for known names and clips long previews',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../inbox.html'),'utf8');
 assert.match(html,/savedName\?'<span class="pc-phone-line">'\+esc\(c.phone\)/);
 assert.match(html,/\.conversation-list\{overflow-x:hidden\}/);
});
