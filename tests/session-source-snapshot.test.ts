import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import YAML from 'yaml';
import { hashFile } from '../src/core/io.js';
import { SessionStore } from '../src/session/store.js';

const owner = {id:'owner', name:'Fixture owner', role:'owner'} as const;
let dir:string, file:string, config:string, store:SessionStore;
beforeEach(async()=>{
  dir=await fs.mkdtemp(path.join(process.cwd(),'projects','snapshot-test-'));
  await fs.cp(path.join(process.cwd(),'projects','demo'),dir,{recursive:true});
  file=path.join(dir,'content','slides.yaml'); config=path.join(dir,'project.yaml');
  store=new SessionStore(path.basename(dir));
});
afterEach(async()=>{
  vi.restoreAllMocks(); store?.dispose();
  if(dir) await fs.rm(dir,{recursive:true,force:true});
});

async function externalDeck(){
  const deck=YAML.parse(await fs.readFile(file,'utf8'));
  deck.slides[0].content['en-US'].body='Retain this external edit.';
  return YAML.stringify(deck);
}
function editTitle(){
  return store.operate(owner,{kind:'text',slideId:'S001',locale:'en-US',objectId:'S001:title',
    expectedRevision:store.metadata.revision,value:'A new title',authorize:[]});
}
// Real bytes on disk; inject an outside writer immediately after the selected read
// but before its original bytes reach the parser. No polling, watcher or delay.
function afterReadOnce(target:string, replace:()=>Promise<void>){
  const read=fs.readFile.bind(fs); let fired=false;
  vi.spyOn(fs,'readFile').mockImplementation(async(...args)=>{
    const value=await read(...args);
    if(!fired && args[0]===target){fired=true;await replace();}
    return value;
  });
  return ()=>fired;
}

test.each(['initialize','refresh'] as const)('%s does not bind old slide content to the new file hash',async phase=>{
  if(phase==='refresh') await store.initialize();
  const external=await externalDeck();
  const fired=afterReadOnce(file,()=>fs.writeFile(file,external));
  if(phase==='initialize') await store.initialize();
  else await expect(editTitle()).rejects.toMatchObject({status:409});
  expect(fired()).toBe(true);
  expect(store.loaded.deck.slides[0].content['en-US'].body).toBe('Retain this external edit.');
  const journal=JSON.parse(await fs.readFile(path.join(dir,'.session/state.json'),'utf8'));
  expect(journal.sourceHash).toBe(await hashFile(file));
  await editTitle();
  expect(YAML.parse(await fs.readFile(file,'utf8')).slides[0].content['en-US']).toMatchObject({
    title:'A new title',body:'Retain this external edit.'
  });
});

test('a configuration reread must use the deck selected by those same bytes',async()=>{
  const alternate=path.join(dir,'content','other.yaml');
  await fs.writeFile(alternate,await externalDeck());
  const original=await fs.readFile(file);
  const next=YAML.parse(await fs.readFile(config,'utf8'));
  next.content='content/other.yaml';
  const fired=afterReadOnce(config,()=>fs.writeFile(config,YAML.stringify(next)));
  await store.initialize();
  expect(fired()).toBe(true);
  expect(store.loaded.config.content).toBe(next.content);
  expect(store.metadata.sourceHash).toBe(await hashFile(alternate));
  await editTitle();
  expect(await fs.readFile(file)).toEqual(original);
  expect(YAML.parse(await fs.readFile(alternate,'utf8')).slides[0].content['en-US']).toMatchObject({
    title:'A new title',body:'Retain this external edit.'
  });
});

test('changing the configured deck during an edit leaves both decks intact',async()=>{
  const alternate=path.join(dir,'content','other.yaml');
  await fs.writeFile(alternate,await externalDeck());
  const next=YAML.parse(await fs.readFile(config,'utf8')); next.content='content/other.yaml';
  await store.initialize();
  const original=await fs.readFile(file), other=await fs.readFile(alternate);
  const rename=fs.rename.bind(fs); let fired=false;
  vi.spyOn(fs,'rename').mockImplementation(async(source,target)=>{
    await rename(source,target);
    if(!fired && target===path.join(dir,'.session','pending.json')){
      fired=true; await fs.writeFile(config,YAML.stringify(next));
    }
  });
  await expect(editTitle()).rejects.toMatchObject({status:409});
  expect(fired).toBe(true);
  expect(await fs.readFile(file)).toEqual(original);
  expect(await fs.readFile(alternate)).toEqual(other);
  expect(store.loaded.config.content).toBe(next.content);
});

test('an unstable refresh leaves the previous journal and revision intact, then recovers',async()=>{
  await store.initialize();
  const stateFile=path.join(dir,'.session','state.json');
  const journal=await fs.readFile(stateFile), revision=store.metadata.revision;
  const read=fs.readFile.bind(fs); let replacements=0;
  const spy=vi.spyOn(fs,'readFile').mockImplementation(async(...args)=>{
    const value=await read(...args);
    if(args[0]===file){
      if(++replacements>8) throw new Error('Reader did not stop after bounded retries.');
      await fs.appendFile(file,'\n# External editor is still saving.\n');
    }
    return value;
  });
  await expect(store.refresh()).rejects.toMatchObject({status:409});
  expect(replacements).toBeGreaterThan(1); spy.mockRestore();
  expect(await fs.readFile(stateFile)).toEqual(journal);
  expect(store.metadata.revision).toBe(revision);
  expect(await store.refresh()).toBe(true);
  expect(store.metadata.sourceHash).toBe(await hashFile(file));
});
