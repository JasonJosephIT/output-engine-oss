// Stands in for ffprobe in tests: prints the JSON kept beside the media file as <file>.probe.
import fs from 'node:fs';
const file = process.argv.at(-1) + '.probe';
process.stdout.write(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : 'not a media file');
