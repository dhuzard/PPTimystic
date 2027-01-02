import YAML from 'yaml';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

// Use real launcher, lease, HTTP session and copied fictional project; only desktop
// dialogs/browser dispatch are stand-ins. Native Windows/macOS clicks need a human.
describe.skipIf(process.platform !== 'linux')('desktop launcher', () => {
  let scratch: string, root: string, manifest: string, bin: string;
  const children = new Set<ChildProcess>();
  beforeAll(async () => {
    scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-launch-'));
    root = path.join(scratch, 'PPT Studio with spaces'); bin = path.join(scratch, 'bin');
    for (const dir of [root, bin, path.join(root,'projects'), path.join(root,'scripts')]) await fs.mkdir(dir);
    for (const dir of ['src','config','projects/demo']) await fs.cp(dir,path.join(root,dir),{recursive:true});
    for (const file of ['package.json','tsconfig.json','Open Studio.sh','scripts/launch-studio.mjs']) await fs.copyFile(file,path.join(root,file));
    await fs.chmod(path.join(root,'Open Studio.sh'),0o755);
    manifest = path.join(root,'projects/demo/project.yaml');
    await fs.symlink(path.resolve('node_modules'),path.join(root,'node_modules'),'dir');
    await fs.writeFile(path.join(bin,'zenity'),`#!/bin/sh
case "$1" in
--list) test -n "$ACTION" || exit 1; printf '%s\\n' "$ACTION";;
--entry) test -n "$TITLE" || exit 1; printf '%s\\n' "$TITLE";;
--file-selection) test -n "$PICK" || exit 1; printf '%s\\n' "$PICK";;
--info) while test ! -f "$STOP"; do sleep .05; done;;
--error) exit 0;;
*) exit 2;;
esac\n`,{mode:0o755});
    // A real desktop receives the private invitation. Keep this synthetic record
    // inside its private temporary test directory; never print it in diagnostics.
    await fs.writeFile(path.join(bin,'xdg-open'),'#!/bin/sh\ntest -z "$FAIL_OPEN" || exit 2\nprintf %s "$1" > "$LINK"\n',{mode:0o755});
  });
  afterAll(async () => {
    for (const child of children) child.kill();
    if(scratch) await fs.rm(scratch,{recursive:true,force:true});
  });
  function launch(pick = manifest, extra: Record<string,string> = {}, install = root) {
    const link = path.join(scratch, crypto.randomUUID()), stop = path.join(scratch, crypto.randomUUID());
    const child=spawn(path.join(install,'Open Studio.sh'),[],{cwd:os.tmpdir(),env:{...process.env,PATH:bin+path.delimiter+process.env.PATH,ACTION:'Open presentation',PICK:pick,LINK:link,STOP:stop,...extra},stdio:['ignore','pipe','pipe']});
    children.add(child); let logs='';
    child.stdout.on('data',v=>logs+=v);child.stderr.on('data',v=>logs+=v);
    const done=new Promise<number|null>((resolve,reject)=>{
      child.once('error',reject);child.once('exit',code=>{children.delete(child);resolve(code);});
    });
    return {link,stop,done,logs:()=>logs};
  }
  async function connect(instance: ReturnType<typeof launch>) {
    let raw='';
    for(let i=0;i<300&&!raw;i++){raw=await fs.readFile(instance.link,'utf8').catch(()=> '');if(!raw) await sleep(50);}
    expect(Boolean(raw),'opener received a private URL: '+instance.logs()).toBe(true);
    const u=new URL(raw); expect(u.hostname).toBe('127.0.0.1');expect(Number(u.port)).toBeGreaterThan(0);
    const token=new URLSearchParams(u.hash.slice(1)).get('token');
    expect(Boolean(token)).toBe(true);expect((await fetch(u.origin+'/api/state')).status).toBe(401);
    const post=await fetch(u.origin+'/api/join',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Test scientist',token})});
    expect(post.status).toBe(200);const cookie=post.headers.get('set-cookie')!.split(';')[0];
    return {origin:u.origin,call:async(route:string,value?:unknown)=>fetch(u.origin+route,{method:value===undefined?'GET':'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(value)})};
  }
  test('cancel, bad selection and absent dependencies produce no session', async () => {
    const cancel=launch(''); expect(await cancel.done).toBe(0);
    for(const file of [path.join(root,'projects/demo/not-project.yaml'), path.join(root,'projects/missing/project.yaml'),path.join(scratch,'project.yaml'),path.dirname(manifest)+'/../demo/project.yaml']){
      const bad=launch(file); expect(await bad.done).toBe(1); expect(bad.logs()).toContain('Choose an existing project.yaml');
    }
    await fs.symlink(path.dirname(manifest),path.join(root,'projects','alias'));
    const alias=launch(path.join(root,'projects/alias/project.yaml'));expect(await alias.done).toBe(1);
    const empty=path.join(scratch,'uninstalled'), project=path.join(empty,'projects','example');
    await fs.mkdir(project,{recursive:true});await fs.mkdir(path.join(empty,'scripts'));
    for (const file of ['scripts/launch-studio.mjs','Open Studio.sh']) await fs.copyFile(path.join(root,file),path.join(empty,file));
    await fs.chmod(path.join(empty,'Open Studio.sh'),0o755);
    const selected=path.join(project,'project.yaml');await fs.copyFile(manifest,selected);
    const missing=launch(selected,{},empty);expect(await missing.done).toBe(1);expect(missing.logs()).toContain('npm ci');
    expect(await fs.stat(path.join(project,'.session')).catch(()=>null)).toBeNull();
  });
  test('stop/reopen preserves an authenticated edit, duplicate startup leaves the first listener alive',async()=>{
    const first=launch(); const a=await connect(first);
    const other=launch(); expect(await other.done).toBe(1); expect(other.logs()).toContain('already has an open Studio');
    const state=await (await a.call('/api/state')).json();
    const geometry={x:.8,y:5.2,w:11.5,h:1};
    const request={slideId:'S001',locale:'en-US',objectId:'S001:body',expectedRevision:state.revision,kind:'geometry',value:geometry};
    expect((await a.call('/api/operations',request)).status).toBe(200);
    await fs.writeFile(first.stop,'stop');expect(await first.done).toBe(0);expect(first.logs()).toBe('');
    await expect(fetch(a.origin)).rejects.toThrow();expect(await fs.stat(path.join(root,'projects/demo/.session/server.lock')).catch(()=>null)).toBeNull();
    const second=launch(), b=await connect(second);const saved=await (await b.call('/api/state')).json();
    expect(saved.slides[0].scene.objects.find((o:{id:string})=>o.id==='S001:body')).toMatchObject(geometry);
    await fs.writeFile(second.stop,'stop');expect(await second.done).toBe(0);expect(second.logs()).toBe('');
  });
  test('New creates a real unapproved draft, reusing a title never overwrites the first one', async()=>{
    const title = 'Mesure / étalon', dir = path.join(root,'projects','deck-mesure-etalon');
    const first = launch('',{ACTION:'New presentation',TITLE:title});
    const a=await connect(first);
    const config=YAML.parse(await fs.readFile(path.join(dir,'project.yaml'),'utf8'));
    expect(config).toMatchObject({title,brief_required:true,source_locale:'en-US',output_locales:['en-US','fr-FR']});
    const brief=path.join(dir,'presentation-brief.yaml');
    const bytes=await fs.readFile(brief);
    expect(YAML.parse(bytes.toString()).approval).toBeUndefined();
    const ready=await (await a.call('/api/readiness')).json();
    expect(ready.status).toMatchObject({required:true,can_deliver:false});
    expect(await fs.readdir(path.join(dir,'output'))).toEqual([]);
    await fs.writeFile(first.stop,'stop'); expect(await first.done).toBe(0);
    const second=launch('',{ACTION:'New presentation',TITLE:title});
    await connect(second);
    expect(YAML.parse(await fs.readFile(path.join(dir+'-2','project.yaml'),'utf8')).title).toBe(title);
    expect(await fs.readFile(brief)).toEqual(bytes);
    await fs.writeFile(second.stop,'stop'); expect(await second.done).toBe(0);
    expect(first.logs()+second.logs()).toBe('');
  });
  test('cancel or invalid title changes no project; New refuses a linked projects folder',async()=>{
    const projects=path.join(root,'projects'), before=await fs.readdir(projects);
    for(const [action,title,code] of [['','',0],['New presentation','',0],['New presentation','  ',0],['New presentation','x'.repeat(161),1]] as const){
      const x=launch('',{ACTION:action,TITLE:title});
      expect(await x.done).toBe(code);
      expect(await fs.stat(x.link).catch(()=>null)).toBeNull();
      expect(await fs.readdir(projects)).toEqual(before);
    }
    const install=path.join(scratch,'linked-install'), outside=path.join(scratch,'other-projects');
    await fs.mkdir(path.join(install,'scripts'),{recursive:true}); await fs.mkdir(outside);
    await fs.symlink(outside,path.join(install,'projects'),'dir');
    for (const file of ['scripts/launch-studio.mjs','Open Studio.sh']) await fs.copyFile(path.join(root,file),path.join(install,file));
    await fs.chmod(path.join(install,'Open Studio.sh'),0o755);
    const x=launch('',{ACTION:'New presentation',TITLE:'Test'},install);
    expect(await x.done).toBe(1); expect(x.logs()).toContain('ordinary directory');
    expect(await fs.readdir(outside)).toEqual([]);
  });
  test('failed browser launch preserves a new draft and tells the creator how to reopen it',async()=>{
    const failed=launch('',{ACTION:'New presentation',TITLE:'Recovery',FAIL_OPEN:'yes'});
    expect(await failed.done).toBe(1);
    expect(failed.logs()).toContain('Choose Open presentation and select projects/deck-recovery/project.yaml');
    expect(failed.logs()).not.toMatch(/token|https?:/i);
    const file=path.join(root,'projects/deck-recovery/project.yaml');
    const before=await fs.readFile(file);
    const reopened=launch(file); await connect(reopened);
    await fs.writeFile(reopened.stop,'stop'); expect(await reopened.done).toBe(0);
    expect(await fs.readFile(file)).toEqual(before);
  });
  test('failed browser dispatch releases the lease without printing an invitation',async()=>{
    const failed=launch(manifest,{FAIL_OPEN:'yes'});expect(await failed.done).toBe(1);
    expect(failed.logs()).toContain('Could not open your default browser');expect(failed.logs()).not.toMatch(/token|https?:/i);
    expect(await fs.stat(path.join(root,'projects/demo/.session/server.lock')).catch(()=>null)).toBeNull();
  });
});
