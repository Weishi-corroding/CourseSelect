import {it,expect,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRuntimePool} from '../server/runtime-pool';
import {createBackend} from '../server/app';

it('requires a loopback policy endpoint for a deployed backend',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'cas-policy-config-'));
  try{
    const options={directory,publicOrigin:'https://course.wishsite.test',gatewayKey:'a'.repeat(64)};
    await expect(createBackend(options)).rejects.toThrow('后台权限检查');
    await expect(createBackend({...options,policyUrl:'https://evil.test/internal/cas/access'})).rejects.toThrow('本机端点');
  }finally{await rm(directory,{recursive:true,force:true});}
});
it('pauses scheduled work on policy denial or outage, persists the stop, and isolates recreated usernames',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'cas-policy-work-'));
  let allowed=true,fail=false;
  const authorize=async()=>{if(fail)throw new Error('fixture outage');return { allowed };};
  try{
    let pool=createRuntimePool(directory,true,undefined,authorize);
    let entry=await pool.get('same-name','a'.repeat(64));
    const view:any=await entry.runtime.dispatch('/desktop/account-save',{username:'fixture',password:'fixture-only',remember:true});
    await entry.runtime.dispatch('/desktop/direct-plan',{cttId:'999999',courseCode:'FIX',courseName:'Fixture'}).catch(()=>{});
    // Seed a scheduled task via the encrypted persistent format to simulate a restart.
    const state:any=await entry.storage.read();
    const section={cttId:'999999',courseCode:'FIX',courseName:'Fixture',classNo:'1',teacher:'',capacity:30,enrolled:0,applied:0,campus:'',scope:'',schedule:[]};
    state.tasks=[{id:'fixture-task',accountId:view.people[0].id,kind:'pickup',mode:'pickup',section,candidates:[section],prerequisites:[],failures:0,state:'watching',interval:1,nextAt:Date.now()+100000,scheduledAt:Date.now()+100000,updatedAt:Date.now(),message:''}];
    await entry.storage.write(state);
    pool=createRuntimePool(directory,true,undefined,authorize);await pool.initialize();entry=await pool.get('same-name','a'.repeat(64));
    expect((await entry.runtime.dispatch<any>('/state')).tasks[0].scheduledAt).toBeGreaterThan(Date.now());
    allowed=false;expect(await entry.permitted()).toBe(false);
    const stopped=await entry.runtime.dispatch<any>('/state');
    expect(stopped.tasks[0]).toMatchObject({state:'paused',stopRequested:true});expect(stopped.tasks[0].scheduledAt).toBeUndefined();
    allowed=true;expect(await entry.permitted()).toBe(true);
    expect((await entry.runtime.dispatch<any>('/state')).tasks[0].state).toBe('paused');
    fail=true;expect(await entry.permitted()).toBe(false);
    pool=createRuntimePool(directory,true,undefined,authorize);await pool.initialize();
    expect((await (await pool.get('same-name','a'.repeat(64))).runtime.dispatch<any>('/state')).tasks[0].state).toBe('paused');
    fail=false;
    const replacement=await pool.get('same-name','b'.repeat(64));expect((await replacement.runtime.dispatch<any>('/state')).people).toHaveLength(0);
  }finally{await rm(directory,{recursive:true,force:true});}
});

it('checks policy again before outbound login requests instead of trusting a previous allowed check',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'cas-policy-wire-'));
  let allowed=true;
  const wire=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('No real network allowed'));
  try{
    const pool=createRuntimePool(directory,true,undefined,async()=>({ allowed })),entry=await pool.get('fixture','a'.repeat(64));
    expect(await entry.permitted()).toBe(true);allowed=false;
    await expect(entry.runtime.dispatch('/login',{username:'fixture',password:'fixture-only',remember:true})).rejects.toThrow();
    expect(wire).not.toHaveBeenCalled();
  }finally{wire.mockRestore();await rm(directory,{recursive:true,force:true});}
});
