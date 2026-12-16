import test from 'node:test'
import assert from 'node:assert/strict'
import { generateCustom, validateCustom, validateExtra, importSchema } from '../src/custom.js'

const schema = { type:'object', properties:{ seed:{type:'integer',minimum:0}, styles:{type:'array',items:{type:'string',enum:['a','b']}} },required:['seed'] }
const generate = { path:'/generate',body:{input:{text:'{{prompt}}',random:'{{extra.seed}}',images:'{{images}}',ratio:'{{aspect_ratio}}'}} }
const input = { prompt:'测试 {{model}}',spec:{extraSchema:schema},extra:{seed:0} }
const io = { apiKey:'fake',image:async x=>x,wait:async()=>{} }
const poll = {path:'/jobs/{{task_id}}',statusPath:'$.status',imagePath:'$.out',successStatus:'done',failureStatus:['failed','cancelled'],intervalMs:500,timeoutMs:1000}
const asyncProvider = {custom:{generate,response:{taskIdPath:'$.id'},poll}}

test('custom JSON: preserves types and data URLs; prompt not evaluated',async()=>{
  const provider = {custom:{generate,response:{imagePath:'$.data[0].url'}}}
  const out = await generateCustom(provider,{...input,references:[{mime:'image/png',data:Uint8Array.of(1)}]}, {...io,json:async(path,init)=>{
    assert.equal(path,'/generate'); assert.equal(init.headers.Authorization,'Bearer fake')
    assert.deepEqual(JSON.parse(init.body),{input:{text:input.prompt,random:0,images:['data:image/png;base64,AQ==']}})
    return {data:[{url:'payload'}]}
  }})
  assert.equal(out,'payload')
})
test('polling: success, failure, timeout and hostile ID',async()=>{
  const run=(id,...states)=>generateCustom(asyncProvider,input,{...io,json:async(path,init)=>{
    if(init.method==='POST') return {id}
    assert.equal(path,'/jobs/123');return {status:states.shift(),out:'ok'}
  }})
  assert.equal(await run(123,'pending','done'),'ok')
  await assert.rejects(run(123,'cancelled'),/failed/)
  await assert.rejects(run(123,'pending','pending'),/timed out/)
  await assert.rejects(run('../secret'),/task ID/)
})
test('extra is closed and bounded',()=>{
  validateExtra(undefined,{});validateExtra({},{});validateExtra(schema,{seed:0,styles:['a']})
  for(const extra of [{seed:-1},{seed:0,styles:['z']},{},{seed:1,model:'x'},JSON.parse('{"__proto__":{}}')]) assert.throws(()=>validateExtra(schema,extra))
  assert.throws(()=>validateExtra(undefined,{seed:1}))
  assert.throws(()=>validateExtra({properties:{api_key:{type:'string'}}},{api_key:'x'}))
})
test('rejects host, traversal, secret placeholders and executable expressions',()=>{
  for(const path of ['//evil','https://evil','/../evil','/%2e%2e','/{{model}}']) assert.throws(()=>validateCustom({custom:{...asyncProvider.custom,generate:{...generate,path}}}))
  for(const x of ['{{apiKey}}','{{extra.constructor}}','{{process.exit()}}','https://evil']) assert.throws(()=>validateCustom({custom:{...asyncProvider.custom,generate:{...generate,body:{...generate.body,x}}}}))
})
test('import schema is inert, resolves local references only',()=>{
  const doc={paths:{'/make':{post:{requestBody:{content:{'application/json':{schema:{$ref:'#/components/schemas/Input'}}}}}}},components:{schemas:{Input:schema}},servers:[{url:'https://evil'}]}
  const draft=importSchema(doc)
  assert.equal(draft.custom.generate.path,'/make');assert.equal(draft.custom.generate.body.seed,'{{extra.seed}}')
  assert.equal(JSON.stringify(draft).includes('evil'),false)
  assert.equal(importSchema(schema).extraSchema.properties.seed.minimum,0)
  assert.throws(()=>importSchema({$ref:'https://evil'}))
})
