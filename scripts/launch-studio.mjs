// Desktop entry point. Never send Studio invitations to stdout, stderr or a file.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const projects = path.join(root, 'projects');
const pickerTitle = 'Choose project.yaml inside PPTimystic’s projects folder';
const stopText = 'Your presentation is open in Studio. Save your changes there first. Click Stop Studio (or close this message) to stop this session.';
const setupText = 'PPTimystic needs Node.js 22.13+ and its project dependencies. Ask your installer to run npm ci in the installation folder.';
const invalid = 'Choose an existing project.yaml directly inside projects/<project-name> in this installation.';
const guiMissing = 'Cannot open the desktop dialog. Use a graphical desktop (Linux requires Zenity and xdg-open).';
class Notice extends Error {}

// No shell: paths, messages and the browser URL are data, never script source.
function command(file, args, { env, signal, cancel = false } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { env: env && { ...process.env, ...env }, signal, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout.replace(/\r?\n$/, ''));
        if (cancel && err.code === 1 && !/cannot open display|failed to initialize|can’t open display/i.test(stderr)) return resolve('');
        reject(new Notice(guiMissing));
      });
  });
}
function ps(script, options) {
  return command('powershell.exe', ['-NoProfile', '-STA', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " + script], options);
}
const newAction = 'New presentation', openAction = 'Open presentation';
async function chooseAction(signal) {
  if (process.platform === 'win32') return ps(
    "Add-Type -AssemblyName System.Windows.Forms; $r=[Windows.Forms.MessageBox]::Show('Create a new presentation? Yes: New. No: Open existing.','PPTimystic Studio','YesNoCancel','Question'); if ($r -eq 'Yes') { 'New presentation' } elseif ($r -eq 'No') { 'Open presentation' }",
    { signal });
  if (process.platform === 'darwin') return command('osascript', ['-e',
    'try\nreturn button returned of (display dialog "What would you like to do?" with title "PPTimystic Studio" buttons {"Cancel","New presentation","Open presentation"} default button 3 cancel button 1)\non error number -128\nreturn ""\nend try'], { signal });
  return command('zenity', ['--list', '--radiolist', '--title=PPTimystic Studio', '--text=What would you like to do?',
    '--column=Select', '--column=Action', '--print-column=2', 'TRUE', openAction, 'FALSE', newAction], { signal, cancel: true });
}
async function askTitle(signal) {
  if (process.platform === 'win32') return ps(
    "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.Interaction]::InputBox('Title for your new draft:','New presentation')",
    { signal });
  if (process.platform === 'darwin') return command('osascript', ['-e',
    'try\nreturn text returned of (display dialog "Title for your new draft:" with title "New presentation" default answer "")\non error number -128\nreturn ""\nend try'], { signal });
  return command('zenity', ['--entry', '--title=New presentation', '--text=Title for your new draft:'], { signal, cancel: true });
}
async function pick(signal) {
  if (process.platform === 'win32') return ps(
    "Add-Type -AssemblyName System.Windows.Forms; $d=New-Object Windows.Forms.OpenFileDialog; $d.InitialDirectory=$env:STUDIO_PROJECTS; $d.Filter='Project manifest (project.yaml)|project.yaml'; if ($d.ShowDialog() -eq 'OK') { [Console]::WriteLine($d.FileName) }",
    { env: { STUDIO_PROJECTS: projects }, signal });
  if (process.platform === 'darwin') return command('osascript', ['-e',
    'try\nreturn POSIX path of (choose file with prompt "Choose project.yaml in the projects folder" default location (POSIX file (system attribute "STUDIO_PROJECTS")))\non error number -128\nreturn ""\nend try'], { env: { STUDIO_PROJECTS: projects }, signal });
  return command('zenity', ['--file-selection', '--title=' + pickerTitle, '--filename=' + projects + path.sep, '--file-filter=project.yaml'], { signal, cancel: true });
}
async function message(text, stop = false, signal) {
  if (process.platform === 'win32') return ps(
    "Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show($env:STUDIO_TEXT,'PPTimystic Studio')",
    { env: { STUDIO_TEXT: stop ? text.replace('Click Stop Studio', 'Click OK') : text }, signal });
  if (process.platform === 'darwin') return command('osascript', ['-e',
    'display dialog (system attribute "STUDIO_TEXT") with title "PPTimystic Studio" buttons {"' + (stop ? 'Stop Studio' : 'OK') + '"} default button 1'],
    { env: { STUDIO_TEXT: text }, signal, cancel: true });
  return command('zenity', [stop ? '--info' : '--error', '--no-markup', '--title=PPTimystic Studio', '--text=' + text, '--ok-label=' + (stop ? 'Stop Studio' : 'OK')], { signal, cancel: true });
}
function openBrowser(url) {
  const win = process.platform === 'win32';
  const file = win ? 'powershell.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const args = win ? ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; Start-Process -FilePath $env:STUDIO_URL"] : [url];
  return new Promise((resolve, reject) => {
    const opener = spawn(file, args, { stdio: 'ignore', windowsHide: true,
      ...(win && { env: { ...process.env, STUDIO_URL: url } }) });
    opener.once('error', reject);
    opener.once('exit', code => code === 0 ? resolve() : reject(new Error('Browser unavailable')));
    opener.unref(); // An opener that stays with the user's browser must not hold Studio open.
  });
}
async function projectName(file, from) {
  // Do not simplify a path containing '..' across a possible filesystem link.
  const parts = process.platform === 'win32' ? file.split(/[\\/]/) : file.split('/');
  if (parts.includes('..')) throw new Notice(invalid);
  const manifest = path.resolve(from, file);
  const relative = path.relative(projects, manifest).split(path.sep);
  if (relative.length !== 2 || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(relative[0]) || relative[1] !== 'project.yaml') throw new Notice(invalid);
  try {
    for (const dir of [projects, path.join(projects, relative[0])]) if (!(await fs.lstat(dir)).isDirectory()) throw new Error();
    if (!(await fs.lstat(manifest)).isFile()) throw new Error();
    const expected = path.join(await fs.realpath(root),'projects',...relative);
    if (path.relative(expected, await fs.realpath(manifest)) !== '') throw new Error();
  } catch { throw new Notice(invalid); }
  return relative[0];
}
async function run(signal) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || major === 22 && minor < 13) throw new Notice(setupText);
  if (process.argv.length > 3) throw new Notice(invalid);
  const from = process.cwd(), arg = process.argv[2];
  process.chdir(root); // The existing Studio resolves its projects and themes from cwd.
  const action = arg === undefined ? await chooseAction(signal) : openAction;
  if (!action || signal.aborted) return;
  let project, title;
  if (action === newAction) {
    title = (await askTitle(signal)).trim();
    if (!title || signal.aborted) return;
    if ([...title].length > 160 || /[\u0000-\u001f\u007f]/u.test(title)) throw new Notice('Choose a single-line presentation title of at most 160 characters.');
    // Never use the title as a path. Prefix also avoids Windows device names.
    const short = title.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').slice(0,48).replace(/^-+|-+$/g,'');
    project = 'deck-' + (short || 'presentation');
    try {
      if (!(await fs.lstat(projects)).isDirectory() || path.relative(path.join(await fs.realpath(root),'projects'), await fs.realpath(projects)) !== '') throw new Error();
    } catch { throw new Notice('Cannot create a draft: the projects folder must be an ordinary directory in this installation.'); }
  } else if (action === openAction) {
    const selected = arg ?? await pick(signal);
    if (!selected || signal.aborted) return;
    project = await projectName(selected, from);
  } else { throw new Notice('Choose New presentation or Open presentation.'); }
  let startSession, tsImport;
  try {
    ({ tsImport } = await import('tsx/esm/api'));
    ({ startSession } = await tsImport('../src/session/server.ts', import.meta.url));
  } catch { throw new Notice(setupText); }
  if (signal.aborted) return;
  if (action === newAction) {
    try {
      const { createProject, availableName } = await tsImport('../src/core/projects.ts', import.meta.url);
      const { readYaml } = await tsImport('../src/core/io.ts', import.meta.url);
      const { projectSchema, themeSchema } = await tsImport('../src/core/model.ts', import.meta.url);
      const config = projectSchema.parse({ ...await readYaml(path.join(root,'config/defaults.yaml')), title });
      themeSchema.parse(await readYaml(path.join(root,'config/themes',config.theme + '.yaml')));
      if (!['en-US','fr-FR'].includes(config.source_locale)) throw new Error('Unsupported starter language');
      project = await availableName(project);
      if (signal.aborted) return;
      await createProject({name:project, title, source:config.source_locale, locales:config.output_locales, theme:config.theme, briefRequired:true});
    } catch { throw new Notice('Could not create the draft. Check the installation defaults and projects folder. Existing projects are not overwritten.'); }
  }
  if (signal.aborted) return;
  const location = 'projects/' + project + '/project.yaml';
  const recovery = action === newAction ? ' Your draft was saved. Choose Open presentation and select ' + location + ' to resume.' : '';
  let session;
  try {
    session = await startSession({ project, host: '127.0.0.1', port: 0 });
  } catch (e) {
    throw new Notice(e?.message?.includes('already has an active session')
      ? 'This project already has an open Studio. Return to it or stop it before reopening.'
      : 'Studio could not start. Check that the project files are valid and writable and that local connections are allowed.' + recovery);
  }
  try {
    if (signal.aborted) return;
    // Some desktop openers remain alive with the browser. Do not wait for them before showing Stop.
    const launched = openBrowser(session.url + '/#token=' + session.ownerToken);
    const failed = launched.then(() => new Promise(() => {}), () => { throw new Notice('Could not open your default browser. Check the desktop browser association and try again.' + recovery); });
    const dialog = new AbortController();
    try {
      const intro = action === newAction ? 'Draft saved: ' + location + '. Open Goal & audience in Studio to complete your brief. The starter slides are fictional examples.\n\n' : '';
      await Promise.race([failed, message(intro + stopText, true, AbortSignal.any([signal, dialog.signal]))]);
    } finally { dialog.abort(); }
  } finally { await session.close(); }
}

const controller = new AbortController();
for (const name of ['SIGINT', 'SIGTERM', ...(process.platform !== 'win32' ? ['SIGHUP'] : [])]) process.once(name, () => controller.abort());
try { await run(controller.signal); }
catch (e) {
  if (!controller.signal.aborted) {
    const text = e instanceof Notice ? e.message : 'Studio could not be opened. Check your installation and try again.';
    process.stderr.write(text + '\n');
    await message(text, false, controller.signal).catch(() => {});
    process.exitCode = 1;
  }
}
