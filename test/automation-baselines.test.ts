import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { readTasks } from '../src/data.js';
import { benchmarkSeeds } from '../src/aflow-seed.js';

test('complete experiment launcher creates method directories before starting nested search outputs',async()=>{
  await promisify(execFile)('python3',['-c',`
import io,json,os,sys,tempfile
from pathlib import Path
from unittest.mock import patch
from scripts.automation_experiment import main
with tempfile.TemporaryDirectory() as root:
 calls=[]
 class Child:
  pid=123
  def __init__(self,args,**kwargs):
   self.bridge=args==['node','baselines/bridge.mjs'];calls.append(args)
   if '--out' in args:assert Path(args[args.index('--out')+1]).parent.exists()
   if 'search' in args:
    candidate=Path(root)/'MFlow/search/round-candidates/round-1.json';candidate.parent.mkdir(parents=True,exist_ok=True);candidate.write_text('{}')
  def poll(self):return None if self.bridge else 0
  def terminate(self):pass
  def wait(self,**kwargs):return 0
 with patch.dict(os.environ,{'MFLOW_MODEL':'deepseek-flash','MFLOW_MIN_FREE_GIB':'0','BENCHMARK_HOME':root}),patch.object(sys,'argv',['runner','--run',root]),patch('scripts.automation_experiment.subprocess.Popen',Child),patch('scripts.automation_experiment.urllib.request.urlopen',return_value=io.StringIO(json.dumps({'runDirectory':root}))),patch('scripts.automation_experiment.time.sleep'):
  main()
 jobs=json.loads((Path(root)/'jobs.json').read_text())['jobs']
 assert len(jobs)==5 and all(r['status']=='completed' for r in jobs.values())
 assert len(calls)==7
 assert not any('--test-round' in c or any('round-candidates' in str(a) for a in c) for c in calls)
 assert json.loads((Path(root)/'scheduler.json').read_text())['testPolicy']=='final-only'
 calls.clear();(Path(root)/'jobs.json').write_text(json.dumps({'jobs':{'MFlow':{'status':'queued'}}}))
 with patch.dict(os.environ,{'MFLOW_MODEL':'deepseek-flash','MFLOW_MIN_FREE_GIB':'0','BENCHMARK_HOME':root}),patch.object(sys,'argv',['runner','--run',root,'--resume','--methods','MFlow']),patch('scripts.automation_experiment.subprocess.Popen',Child),patch('scripts.automation_experiment.time.sleep'):
  main()
 assert len(calls)==2 and 'search' in calls[0] and 'evaluate' in calls[1]
 assert list(json.loads((Path(root)/'jobs.json').read_text())['jobs'])==['MFlow']
 calls.clear()
 with patch.dict(os.environ,{'MFLOW_MODEL':'deepseek-flash','MFLOW_MIN_FREE_GIB':'0','BENCHMARK_HOME':root}),patch.object(sys,'argv',['runner','--run',root,'--resume','--methods','SingleLLM']),patch('scripts.automation_experiment.subprocess.Popen',Child),patch('scripts.automation_experiment.time.sleep'):
  main()
 assert len(calls)==2 and 'seed' in calls[0] and 'evaluate' in calls[1]
 assert calls[0][calls[0].index('--initialization')+1]=='single'
 assert json.loads((Path(root)/'scheduler.json').read_text())['phases']=={'SingleLLM':['test']}
 single=Path(root)/'SingleLLM';(single/'seed.json').write_text('{}');(single/'test').mkdir();(single/'test/manifest.json').write_text('{}')
 (Path(root)/'jobs.json').write_text(json.dumps({'jobs':{'SingleLLM':{'status':'failed'}}}));calls.clear()
 with patch.dict(os.environ,{'MFLOW_MODEL':'deepseek-flash','MFLOW_MIN_FREE_GIB':'0','BENCHMARK_HOME':root}),patch.object(sys,'argv',['runner','--run',root,'--resume','--methods','SingleLLM']),patch('scripts.automation_experiment.subprocess.Popen',Child),patch('scripts.automation_experiment.time.sleep'):
  main()
 assert len(calls)==1 and 'evaluate' in calls[0] and '--resume' in calls[0]
`]);
});

test('legacy disk failures remain resumable infrastructure failures, not scored answers',async()=>{
  await promisify(execFile)('python3',['-c',`
import sys,types,tempfile,contextvars
from pathlib import Path
from unittest.mock import patch
class TransportFailure(BaseException):pass
with tempfile.TemporaryDirectory() as root:
 scope=contextvars.ContextVar('scope');out=Path(root)/'DyLAN/test';out.mkdir(parents=True)
 calls=[]
 def rpc(route,task,**kwargs):
  calls.append(route)
  return {'checkpoint':False} if route=='start' else {'score':0,'partialCredit':0}
 stub=types.SimpleNamespace(RUNS=Path(root),SCOPE=scope,tasks=lambda _:[],freeze_run=lambda *a:None,benchmark_rpc=rpc,usage=lambda *a:0,save_row=lambda *a:None,TransportFailure=TransportFailure)
 with patch.dict(sys.modules,{'bench_common':stub}):
  import baselines.automation_run as runner
  class Method:
   def solve(self,prompt):raise OSError(28,'No space left on device')
  runner.method=Method()
  try:runner.episode('DyLAN','test',{'id':'fixture','prompt':'public task'})
  except TransportFailure:pass
  else:raise AssertionError('Disk failure must escape scoring')
  assert calls==['start']
`]);
});

test('legacy MATH round observer verifies its frozen candidate without entering optimization',async t=>{
  const python=resolve('../MFlow-baselines/.venv-aflow/bin/python');
  try{await access(python);}catch{t.skip('Native AFlow environment required');return;}
  await promisify(execFile)(python,['-c',`
import sys,tempfile,json,hashlib,asyncio
from pathlib import Path
from unittest.mock import patch,AsyncMock
sys.path.insert(0,str(Path('baselines').resolve()))
import bench_common as common
with tempfile.TemporaryDirectory() as tmp:
 root=Path(tmp);common.RUNS=root
 sys.argv=['aflow.py','--phase','search-test','--test-round','1','--test-out',str(root/'observed')]
 import aflow
 source=common.SOURCES/'AFlow/workspace/MATH/workflows/round_1'
 candidate=root/'AFlow/round-candidates/round-1.json';candidate.parent.mkdir(parents=True)
 candidate.write_text(json.dumps({'round':1,'files':{n:hashlib.sha256((source/n).read_bytes()).hexdigest() for n in ('graph.py','prompt.py')}}))
 with patch.object(aflow,'freeze_run'),patch.object(aflow,'test',new_callable=AsyncMock) as test,patch.object(aflow.optimizer,'optimize',side_effect=AssertionError('test entered search')):
  asyncio.run(aflow.main());assert test.await_args.args[0]==1
  candidate.write_text(json.dumps({'round':1,'files':{'graph.py':'changed'}}))
  try:asyncio.run(aflow.main())
  except RuntimeError as error:assert 'Frozen round workflow changed' in str(error)
  else:raise AssertionError('changed candidate accepted')
`],{maxBuffer:1024*1024});
});

test('remote progress separates known usage and methods while the journal is being appended',async()=>{
  await promisify(execFile)('python3',['-c',`
import contextlib,io,json,tempfile
from pathlib import Path
from unittest.mock import patch
from scripts.automation_experiment import status,organization_progress
assert organization_progress([{'organization':{'actions':{'SPAWN':2},'depth':2,'programs':[{'origin':'generated'}],'tools':[{'origin':'generated'}],'toolUsage':[{'name':'generated_add','status':'success'},{'name':'generated_bad','status':'failed'}],'graphs':[{'nodes':[{'id':'child/check','dependencies':['root/solve']}]}]}}])=={'evaluatedTasks':1,'tasksWithSpawn':1,'generatedPrograms':1,'createdTools':1,'generatedToolCalls':2,'successfulGeneratedToolCalls':1,'crossAgentEdges':1,'maxDepth':2,'nodeFailures':{}}
with tempfile.TemporaryDirectory() as root:
 out=Path(root);folder=out/'MFlow/search/round-1/pass-0';folder.mkdir(parents=True)
 (folder/'0.usage.json').write_text(json.dumps([{'status':'known','charged':5},{'status':'unknown','charged':99}]))
 (out/'usage.jsonl').write_text(json.dumps({'method':'DyLAN','phase':'DyLAN:pilot','charged':20,'unknownUsage':False})+'\\n'+ '{"partial":')
 af=out/'AFlow/search';af.mkdir(parents=True)
 (af/'results.jsonl').write_text(json.dumps({'round':2,'repeat':0,'score':1,'partialCredit':1,'tokens':20})+'\\n')
 text=io.StringIO()
 with patch('scripts.automation_experiment.urllib.request.urlopen',side_effect=OSError),contextlib.redirect_stdout(text):status(out)
 report=json.loads(text.getvalue())
 assert report['methods']['MFlow']['cost']['search']=={'knownTokens':5,'unknownCalls':1}
 assert report['baselineCost']['DyLAN']['phases']['DyLAN:pilot']['knownTokens']==20
 assert report['baselineCost']['AFlow']['knownTokens']==0
 assert report['methods']['AFlow']['currentValidation']['completed']==1
 assert report['methods']['AFlow']['search']['passRate']==1
 (out/'experiment-manifest.json').write_text(json.dumps({'benchmark':'math'}))
 (af/'results.jsonl').write_text(json.dumps({'round':'round_1','score':1,'tokens':20})+'\\n')
 text=io.StringIO()
 with patch('scripts.automation_experiment.urllib.request.urlopen',side_effect=OSError),contextlib.redirect_stdout(text):status(out)
 report=json.loads(text.getvalue())
 assert report['methods']['AFlow']['currentValidation']['planned']==119
 assert report['methods']['AFlow']['currentValidation']['pass']==0
`]);
});

test('official baseline API worlds are isolated and resumed grading buys no model calls; native static Custom executes Ditto tools', async t=>{
  const python=resolve('../MFlow-baselines/.venv-aflow/bin/python');
  try{await access(python);await readTasks('benchmark:automationbench/search');}catch{t.skip('Official local assets required');return;}
  const task=(await readTasks('benchmark:automationbench/search')).find(t=>t.reference?.automationTaskId==='simple.email_sf_contact_phone_update')!;
  const dir=await mkdtemp(resolve('runs/automation-fixture-'));
  let calls=0,log='',providerMode='normal';
  const provider=createServer(async(req,res)=>{
    let text='';for await(const part of req)text+=part;
    const input=JSON.parse(text);calls++;
    if(providerMode==='unavailable'){res.statusCode=503;res.end(JSON.stringify({error:'Offline fixture provider unavailable'}));return;}
    assert.ok(!text.includes('initial_state')&&!text.includes('_assertion_results'));
    const hasObservation=input.messages.some((m:{role:string})=>m.role==='tool');
    const repair=providerMode==='badargs'&&(!hasObservation||input.messages.at(-1)?.content.includes('expected string'));
    if(input.messages.some((m:{role:string;content:unknown})=>m.role==='tool'&&typeof m.content!=='string')){res.statusCode=400;res.end(JSON.stringify({error:'tool.content must be string'}));return;}
    const message=providerMode==='invalid'?{role:'assistant',content:'Invalid fixture JSON'}:hasObservation&&!repair?{role:'assistant',content:'<response>Updated the contact.</response>'}:{role:'assistant',content:'',tool_calls:[{id:hasObservation?'repair':'update',type:'function',function:{name:'api_fetch',arguments:JSON.stringify({method:'PATCH',url:'https://yourinstance.salesforce.com/services/data/v61.0/sobjects/Contact/003001',params:providerMode==='badargs'&&!hasObservation?{}:null,body:JSON.stringify({Phone:'+1-555-0101'})})}}]};
    const usage={prompt_tokens:10,completion_tokens:10,total_tokens:20};
    const finishReason='tool_calls' in message?'tool_calls':'stop';
    if(input.stream){
      res.setHeader('Content-Type','text/event-stream');
      const delta={...message,...('tool_calls' in message?{tool_calls:message.tool_calls!.map((call,i)=>({index:i,...call}))}:{})};
      res.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:finishReason}],usage})+'\n\ndata: [DONE]\n\n');
    }else{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message,finish_reason:finishReason}],usage}));}
  });
  await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));
  const address=provider.address();if(!address||typeof address==='string')throw new Error('Fixture bind failed');
  const config=join(dir,'protocol.json'),port=18297;
  await writeFile(config,JSON.stringify({benchmark:'automationbench',model:'fixture',runDirectory:dir,temperature:0,maxOutputTokens:4096,providerTimeoutMs:30000,concurrency:2,seed:42,aflow:{validationRounds:1}}));
  const env={...process.env,MFLOW_API_KEY:'fixture',MFLOW_BASE_URL:`http://127.0.0.1:${address.port}`,MFLOW_BASELINE_PORT:String(port),MFLOW_BASELINE_PROTOCOL:config,BENCHMARK_HOME:resolve('../Benchmarks'),MFLOW_BASELINE_ENDPOINT:`http://127.0.0.1:${port}`};
  const bridge=spawn(process.execPath,['baselines/bridge.mjs'],{env,stdio:['ignore','pipe','pipe']});bridge.stdout.on('data',x=>log+=x);bridge.stderr.on('data',x=>log+=x);
  const endpoint=`http://127.0.0.1:${port}`;
  const rpc=async(route:string,body:object)=>{const response=await fetch(endpoint+'/'+route,{method:'POST',body:JSON.stringify(body)});const value=await response.json() as any;if(!response.ok)throw new Error(JSON.stringify(value));return value;};
  try{
    for(let i=0;;i++){if(bridge.exitCode!==null)throw new Error(log||'Bridge exited before readiness');try{await fetch(endpoint+'/status');break;}catch{if(i>=300)throw new Error(log||'Bridge readiness exceeded 30 seconds');await new Promise(r=>setTimeout(r,100));}}
    const scope={method:'DyLAN',phase:'pilot',taskId:task.id,benchmarkTaskId:task.id};
    const other={...scope,method:'EvoAgent'};
    await rpc('start',scope);await rpc('start',other);
    await rpc('sample',{...scope,messages:[{role:'user',content:task.prompt}]});
    assert.equal((await rpc('finish',scope)).score,1);assert.equal((await rpc('finish',other)).score,0);
    assert.equal((await rpc('start',scope)).checkpoint,true);assert.equal((await rpc('finish',scope)).score,1);assert.equal(calls,2);
    const invalidArgs={...scope,method:'AutoAgents'};
    providerMode='badargs';await rpc('start',invalidArgs);
    await rpc('sample',{...invalidArgs,messages:[{role:'user',content:task.prompt}]});
    assert.equal((await rpc('finish',invalidArgs)).score,1);assert.equal(calls,5);
    providerMode='normal';
    const init=await rpc('bootstrap',{});
    const result=await promisify(execFile)(python,['-c',`
import sys,asyncio,json
from pathlib import Path
sys.path.insert(0,'baselines')
sys.path.insert(0,str(Path('../MFlow-baselines/sources/AFlow').resolve()))
import automation_aflow as a
from scripts.async_llm import AsyncLLM
seed=json.loads(sys.argv[1]);out=Path(sys.argv[2]);a.prepare(out,Path('../MFlow-baselines/sources/AFlow').resolve())
directory=out/'workspace/AutomationBench/workflows/round_1';directory.mkdir(parents=True,exist_ok=True)
a.write_static(directory,seed['composition'],seed['prompts'],1)
try:a.write_static(directory,'import os\\nclass Workflow: pass','X = "safe"',1)
except ValueError:pass
else:raise AssertionError('Host imports permitted')
AsyncLLM.__call__=lambda self,prompt:a.sample(prompt,self.sys_msg)
row=a.episode(1,0,'search',json.loads(sys.argv[3]));assert row['score']==1,row
from unittest.mock import patch
from scripts.async_llm import LLMConfig
agent=a.load(1)(name='fixture',llm_config=LLMConfig({'model':'fixture','key':'fixture','base_url':'http://unused'}),dataset='AutomationBench')
stages=[]
def respond(messages,tools=True):
 stages.append(tools)
 return '<solution_letter>A</solution_letter><thought>Observed state</thought>' if 'solution_letter' in str(messages) else '<response>Plan</response>'
with patch.object(a,'call',respond):
 asyncio.run(agent.custom(input='synthetic task',instruction='[PLAN ONLY] Plan dependencies.'))
 asyncio.run(agent.sc_ensemble(solutions=['one','two'],problem='synthetic task'))
 asyncio.run(agent.custom(input='synthetic task',instruction='Execute.'))
assert stages==[False,False,True],stages
import runpy
with patch.object(a,'main') as entry:
 runpy.run_path(str(a.ROOT/'baselines/automation_aflow.py'),run_name='__main__')
 entry.assert_called_once()
print('NATIVE_STATIC_OK')
` ,JSON.stringify(init.seeds[0]),join(dir,'AFlow'),JSON.stringify(task)],{env,maxBuffer:1024*1024,timeout:60000});
    assert.ok(result.stdout.includes('NATIVE_STATIC_OK'));assert.equal(calls,7);
    for(const mode of ['unavailable','invalid']){
      providerMode=mode;
      const response=await fetch(endpoint+'/propose',{method:'POST',body:JSON.stringify({round:2,prompt:'Offline transport fixture only'})});
      assert.equal(response.status,502);
      const error=await response.json() as {fatal:boolean;unavailable:boolean};
      assert.equal(error.fatal,mode==='unavailable');assert.equal(error.unavailable,mode==='unavailable');
    }
  }finally{bridge.kill('SIGKILL');provider.close();await rm(dir,{recursive:true,force:true});}
});

test('MFlow native AFlow search mutates one root with inherited MAS and branch history, then freezes and resumes',async t=>{
  const python=resolve('../MFlow-baselines/.venv-aflow/bin/python'),source=resolve('../MFlow-baselines/sources/AFlow');
  try{await access(python);await access(source);}catch{t.skip('Native AFlow environment required');return;}
  const dir=await mkdtemp(resolve('runs/multi-root-fixture-')),seeds=benchmarkSeeds([{benchmark:'automationbench',metric:'automationbench'}],['single']);
  const evaluated:number[]=[];let proposals=0,frozen=0;
  const server=createServer(async(req,res)=>{
    let text='';for await(const part of req)text+=part;const input=JSON.parse(text);let result:unknown;
    if(req.url==='/bootstrap')result={config:{seed:42,maxRounds:3,validationRounds:1,concurrency:1},questionType:'API workflow',seeds,...seeds[0],interface:'Offline fixture only'};
    else if(req.url==='/evaluate'){evaluated.push(input.round);result={score:input.round/4,meanTokens:10,tokens:10,organizationSummary:{nodeCalls:{'INFER.REASONING.SAMPLE':1}},failures:[]};}
    else if(req.url==='/propose'){proposals++;assert.ok(input.prompt.includes('search_branch_history'));assert.ok(input.prompt.includes('parent_execution'));result={...seeds[0],prompts:{...seeds[0].prompts,agent:'candidate-'+input.round},modification:'A distinct offline change '+input.round};}
    else if(req.url==='/freeze'){frozen=input.round;result={frozen:true};}
    else if(req.url==='/checkpoint-round'){assert.ok(evaluated.includes(input.round));result={exported:true};}
    else throw new Error('Unexpected fixture route');
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result));
  });
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));const address=server.address();if(!address||typeof address==='string')throw new Error('Bind failed');
  try{
    const args=['scripts/aflow_strategy.py',`http://127.0.0.1:${address.port}`,source,dir];
    await promisify(execFile)(python,args,{timeout:60000,maxBuffer:1024*1024});
    assert.deepEqual(evaluated,[1,2,3,4]);assert.equal(proposals,3);assert.equal(frozen,4);
    for(const round of [2,3,4]){
      const root=join(dir,'AutomationBench/workflows');
      const context=JSON.parse(await readFile(join(root,`round_${round}/parent_context.json`),'utf8'));
      const parent=JSON.parse(await readFile(join(root,`round_${context.parentRound}/strategy.json`),'utf8'));
      assert.ok(context.parentRound<round);assert.deepEqual(context.strategy,parent);assert.equal(context.execution.length,1);
      assert.deepEqual(parent.organization.initialAgents.map((a:{id:string})=>a.id),['root']);
    }
    await promisify(execFile)(python,args,{timeout:60000,maxBuffer:1024*1024});
    assert.deepEqual(evaluated,[1,2,3,4]);assert.equal(proposals,3);
  }finally{server.close();await rm(dir,{recursive:true,force:true});}
});
