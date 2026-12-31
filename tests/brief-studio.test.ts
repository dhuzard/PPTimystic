import {expect, test} from 'vitest';
import {chromium, type Page} from 'playwright';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {spawn, execFile} from 'node:child_process';
import {once} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import YAML from 'yaml';

const repo=process.cwd();
const cli=['--import',pathToFileURL(path.join(repo,'node_modules/tsx/dist/loader.mjs')).href,path.join(repo,'src/cli/index.ts')];
const browserTest=test.skipIf(!existsSync(chromium.executablePath()));

async function withStudio(required:boolean,check:(page:Page,dir:string)=>Promise<void>) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'brief-ui-'));
  const name=required?'interview':'demo', dir=path.join(root,'projects',name);
  try {
    await fs.cp(path.join(repo,'config'),path.join(root,'config'),{recursive:true});
    if(required) await promisify(execFile)(process.execPath,[...cli,'new','--yes','--project',name,'--no-render'],{cwd:root});
    else await fs.cp(path.join(repo,'projects','demo'),dir,{recursive:true});
    const child=spawn(process.execPath,[...cli,'session','--project',name],{cwd:root,stdio:['ignore','pipe','pipe']});
    const closed=once(child,'close');
    try {
      const owner=await new Promise<string>((resolve,reject)=>{
        let json='';const timer=setTimeout(()=>reject(new Error('Studio startup timed out')),20000);
        child.stdout.on('data',chunk=>{json+=chunk;try{const info=JSON.parse(json);clearTimeout(timer);resolve(info.owner);}catch{}});
        child.once('error',err=>{clearTimeout(timer);reject(err);});
        child.once('close',code=>{clearTimeout(timer);reject(new Error('Studio exited: '+code));});
      });
      const browser=await chromium.launch();
      try {
        const page=await browser.newPage();
        await page.goto(owner);
        await page.locator('#join-name').fill('Synthetic fixture owner');
        await page.locator('#join-form button').click();
        await page.locator('[data-action="brief-cockpit"]').click();
        await page.locator('dialog .rd-verdict').waitFor();
        await check(page,dir);
      } finally {await browser.close();}
    } finally {if(child.exitCode===null)child.kill();await closed;}
  } finally {await fs.rm(root,{recursive:true,force:true});}
}

async function fillInterview(page:Page) {
  for(const input of await page.locator('textarea[data-brief-group]').all())
    await input.fill('Synthetic interview response: '+await input.getAttribute('data-brief-field'));
  await page.locator('[data-brief-field="duration_minutes"]').fill('25');
}

browserTest('opening and saving the stock demo brief does not imply creator approval',async()=>{
  await withStudio(false,async(page,dir)=>{
    const file=path.join(dir,'presentation-brief.yaml'), badge=page.locator('dialog .rd-verdict');
    expect(await badge.textContent()).toBe('Brief not required');
    expect(await badge.getAttribute('class')).not.toContain('rd-approved-state');
    expect(existsSync(file)).toBe(false); // opening the form is not an edit
    await page.locator('[data-brief-field="purpose"]').fill('Explore this synthetic presentation.');
    await page.locator('#brief-form button[type=submit]').click();
    await page.locator('#notice').getByText(/Optional brief saved/).waitFor();
    const draft=YAML.parse(await fs.readFile(file,'utf8'));
    expect(draft.goal.purpose).toBe('Explore this synthetic presentation.');
    expect(draft.approval).toBeUndefined();
    const config=YAML.parse(await fs.readFile(path.join(dir,'project.yaml'),'utf8'));
    expect(draft.constraints.output_locales).toEqual(config.output_locales);
    await fillInterview(page);
    await page.locator('[data-brief-approve]').click();
    await page.locator('#notice').getByText(/Optional brief approval recorded/).waitFor();
    expect(YAML.parse(await fs.readFile(file,'utf8')).approval.approved_by).toBe('Synthetic fixture owner');
    expect(await badge.textContent()).toBe('Brief not required');
  });
});

browserTest('only the explicit owner action approves a required brief; editing it restores the draft gate',async()=>{
  await withStudio(true,async(page,dir)=>{
    const badge=page.locator('dialog .rd-verdict'), approve=page.locator('[data-brief-approve]');
    expect(await badge.textContent()).toBe('Draft — not approved');
    const banner=page.locator('.reference-notice').filter({hasText:'Before exporting, open Goal & audience'});
    expect(await banner.count()).toBe(1);
    const config=path.join(dir,'project.yaml'), before=await fs.readFile(config);
    await fillInterview(page);
    await page.locator('#brief-form button[type=submit]').click();
    await page.locator('#notice').getByText(/saved as a draft/).waitFor();
    expect(await badge.textContent()).toBe('Draft — not approved');
    await approve.click();
    await badge.getByText('Goal approved',{exact:true}).waitFor();
    await expect.poll(()=>page.locator('[data-action="export-menu"]').isEnabled()).toBe(true);
    expect(await banner.count()).toBe(0);
    const readiness=await (await page.request.get(new URL('/api/readiness',page.url()).href)).json();
    expect(readiness.status.required).toBe(true);
    expect(readiness.status.can_deliver).toBe(false);
    expect(readiness.record).toBeUndefined();
    await page.locator('[data-brief-field="purpose"]').fill('Changed fictional study question.');
    await page.locator('#brief-form button[type=submit]').click();
    await badge.getByText('Draft — not approved',{exact:true}).waitFor();
    await expect.poll(()=>page.locator('[data-action="export-menu"]').isEnabled()).toBe(false);
    expect(await banner.count()).toBe(1);
    expect(YAML.parse(await fs.readFile(path.join(dir,'presentation-brief.yaml'),'utf8')).approval).toBeUndefined();
    expect(await fs.readFile(config)).toEqual(before);
  });
});
