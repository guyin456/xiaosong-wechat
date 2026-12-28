const { execFile } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const python = path.join(os.homedir(), 'Library/Application Support/小松管钱/speech/venv/bin/python');
const script = path.join(__dirname, 'dictate.py');
const failed = (message) => Object.assign(new Error(message), { status: 422 });

function transcribe(body) {
  if (!body || typeof body.audio !== 'string' || body.audio.length > 3200000 ||
      !['mp3', 'wav', 'PCM'].includes(body.format))
    throw failed('请录制 45 秒以内的短句。');
  const audio = Buffer.from(body.audio, 'base64');
  if (audio.length < 96) throw failed('录音太短，请继续按住说话。');
  return new Promise((resolve, reject) => {
    const child = execFile(python, [script, body.format], { timeout: 45000, maxBuffer: 65536 },
      (error, stdout) => {
        if (error) {
          reject(failed('Mac 的本地语音识别暂不可用，可以重试或使用键盘听写。'));
          return;
        }
        try {
          const result = JSON.parse(stdout);
          if (!result.text) throw failed(result.error || '没有听清，请重新录音。');
          resolve({ text: result.text });
        } catch (e) {
          reject(e.status ? e : failed('识别结果无法读取，请重试。'));
        }
      });
    // The callback reports startup errors and timeouts, including a closed stdin.
    child.stdin.on('error', () => {});
    child.stdin.end(audio);
  });
}

module.exports = { transcribe };
