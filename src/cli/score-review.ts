import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { scoreReview } from '../review/score.js';

const usage = 'score-review --context <context.json> --rubric <rubric.json> --rubric-sha256 <PIN> --submission <submission.yaml|json>';
try {
  const { values } = parseArgs({ options: {
    context: { type: 'string' }, rubric: { type: 'string' }, submission: { type: 'string' },
    'rubric-sha256': { type: 'string' }, help: { type: 'boolean', short: 'h' }
  } });
  if (values.help) console.log(usage);
  else {
    if (!values.context || !values.rubric || !values.submission || !values['rubric-sha256']) throw Error(usage);
    const [context, rubric, submission] = await Promise.all([values.context, values.rubric, values.submission].map(path => readFile(path)));
    console.log(JSON.stringify(scoreReview(context, rubric, values['rubric-sha256'], submission), null, 2));
  }
} catch (error) {
  console.error(JSON.stringify({status:'refused', error:error instanceof Error ? error.message : 'unreadable input'}));
  process.exitCode = 1;
}
