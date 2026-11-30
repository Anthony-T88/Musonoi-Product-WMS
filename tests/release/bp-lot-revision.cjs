'use strict';

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const Excel=require('exceljs');

async function verifyBatchRevision(api,request,patch,base,docId,addedId){
 const path=base+'/'+docId,original=await api(path),[originalId]=original.source_ids;
 const first=original.rows[0],ids=[originalId,addedId];
 const reason='Add the omitted approved lot';
 const source=await api(base+'/preview','admin',{ids,document_id:docId,revision:original.revision});
 assert.equal(source.number,original.number);
 assert.equal(source.template_revision,original.template_revision);
 const added=source.rows.find(row=>row.id===addedId);
 assert(added&&added.batch!==first.batch);
 const submit={revision:original.revision,ids,token:source.token,reason,number:original.number,
  header:Object.fromEntries(['mode','border','signature_date'].map(field=>[field,original.header[field]]))};
 await api(path+'/print/preview','admin',{...submit,reason:''},400);
 const outline=await api(path+'/print/preview','admin',submit);
 assert(outline.content.includes(first.batch)&&outline.content.includes(added.batch));
 assert.equal((await api(path)).rows.length,1,'Preview does not update the issued BP');
 const rejected=await patch(path,{...submit,token:'stale'});
 assert.equal(rejected.statusCode,409,rejected.body);
 assert.equal(rejected.json().error,'BP_SOURCE_CHANGED');
 const race=await Promise.all([patch(path,submit),patch(path,submit)]);
 assert.deepEqual(race.map(r=>r.statusCode).sort(),[200,409],race.map(r=>r.body).join(' '));
 const generated=race.find(r=>r.statusCode===200).json();
 assert.equal(generated.document_no,original.number);
 assert.equal(generated.revision,original.revision+1);
 const key=randomUUID();
 const after=await api(path),listing=await api(base+'?'+new URLSearchParams({document_no:original.number,batch_no:added.batch}));
 assert.deepEqual(after.source_ids,[...ids].sort());
 assert.equal(after.versions[0].batch_change_reason,reason);
 assert(after.versions[0].actor_name);
 assert.equal(listing.documents.find(item=>item.id===docId)?.vehicle_count,2);
 assert.equal(Number(listing.documents.find(item=>item.id===docId).net_mt),Number(first.net_mt)+Number(added.net_mt));
 await api(base+'/preview','admin',{ids:[addedId]},409);
 const archived=await request(path+'/print?revision='+original.revision);
 assert.equal(archived.statusCode,200);
 assert(archived.body.includes(first.batch)&&!archived.body.includes(added.batch));
 const excel=async revision=>{
  const file=await request(path+'/excel?revision='+revision);
  assert.equal(file.statusCode,200);
  const book=new Excel.Workbook();await book.xlsx.load(file.rawPayload);
  return JSON.stringify(book.worksheets[0].getSheetValues());
 };
 const oldValues=await excel(original.revision),currentValues=await excel(generated.revision);
 assert(oldValues.includes(first.batch)&&!oldValues.includes(added.batch));
 assert(currentValues.includes(first.batch)&&currentValues.includes(added.batch));
 const removeIds=[addedId];
 const remove=await api(base+'/preview','admin',{ids:removeIds,document_id:docId,revision:after.revision});
 const removed=await patch(path,{...submit,revision:after.revision,ids:removeIds,token:remove.token,reason:'Remove the first lot after review'},key);
 assert.equal(removed.statusCode,200,removed.body);
 assert.equal((await api(base+'/operations/status?'+new URLSearchParams({key,path,method:'PATCH'}))).committed,true);
 const latest=await api(path);
 assert.deepEqual(latest.source_ids,removeIds);
 assert.equal(latest.rows.length,1);
 assert.equal(latest.rows[0].batch,added.batch);
 assert((await api(base)).items.some(item=>item.source_ids.includes(originalId)));
 assert.equal((await excel(original.revision)),oldValues);
 assert.equal((await excel(generated.revision)),currentValues);
 return {docId,number:original.number,nextLot:first.batch,existingLot:added.batch,revision:latest.revision,customerId:latest.customer_id};
}

module.exports={verifyBatchRevision};
