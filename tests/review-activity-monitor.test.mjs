import test from 'node:test';
import assert from 'node:assert/strict';
import {createVisitorRelay} from '../scripts/review-monitor.mjs';
const id='assistant-1800000000000-0d1fe2';
const request={type:'assistant-ask',workspaceVersion:1,question:'Does my meeting fit?',requestId:id};
const status=()=>({type:'bridge-status',connected:true,features:{assistant:true,assistantTools:1,control:true}});
function setup(assistant){
  const sent=[],received=[];
  const r=createVisitorRelay({transmit:v=>sent.push(v),sendLocal:v=>received.push(v),assistant});
  r.open();r.receive(status());
  return {r,sent,received};
}
test('local review is read-only, assistant requests remain opt-in',()=>{
  const {r,sent,received}=setup(false);
  r.request(request);
  assert.equal(received[0].features.assistant,false);
  assert.equal(sent.length,0);
  r.close();
});
test('activity monitor only proxies the explicit assistant question, sanitized prior prompts and matching reply',()=>{
  const {r,sent,received}=setup(true);
  assert.deepEqual(received.shift().features,{assistant:true,assistantTools:1,localMonitor:true});
  for(const type of ['calendar','login','socket-control','feedback','set-control-mode'])r.request({type});
  r.request({...request,token:'ignore',sensorHistory:[{id:34}],previous:['oldest','first','second','third'],lang:'zh',method:'imaginary'});
  assert.deepEqual(sent,[{...request,previous:['first','second','third'],method:'hybrid',lang:'zh'}]);
  const response={type:'assistant-event',requestId:id,event:{kind:'done'}};
  r.receive({...response,requestId:id+'4'}); r.receive({...response,event:{kind:'control'}});r.receive(response);r.receive(response);
  assert.deepEqual(received,[response]);
  r.request(request);
  r.request({type:'assistant-cancel',requestId:id,extra:'x'});
  assert.deepEqual(sent.at(-1),{type:'assistant-cancel',requestId:id});
  r.receive(response);
  assert.equal(received.length,1);
  r.close();
});
test('a legacy bridge or oversized question cannot trigger an external request',()=>{
  const {r,sent,received}=setup(true);
  r.request({...request,question:'x'.repeat(2001)});
  assert.equal(received.at(-1).event.kind,'error');
  r.receive({type:'bridge-status',features:{assistant:true}});
  r.request(request);
  assert.equal(sent.length,0);
  r.close();
});
