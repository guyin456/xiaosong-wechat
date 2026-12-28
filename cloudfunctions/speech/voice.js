const path = require('node:path');
const { pathToFileURL } = require('node:url');
let recognizer;
function recognize(samples) {
  if (!(samples instanceof Float32Array) || !samples.length || samples.length > 16000 * 46)
    throw new Error('请将录音控制在 45 秒内。');
  if (!recognizer) {
    const { OnlineRecognizer } = require('sherpa-onnx-node');
    recognizer = new OnlineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        zipformer2Ctc: { model: path.join(__dirname, 'model.int8.onnx') },
        tokens: path.join(__dirname, 'tokens.txt'),
        numThreads: 1, provider: 'cpu',
      },
      decodingMethod: 'greedy_search',
      enableEndpoint: false,
    });
  }
  const stream = recognizer.createStream();
  stream.acceptWaveform({ samples, sampleRate: 16000 });
  stream.acceptWaveform({ samples: new Float32Array(9600), sampleRate: 16000 });
  stream.inputFinished();
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  return recognizer.getResult(stream).text.trim();
}
const decoderReady = import(pathToFileURL(require.resolve('mpg123-decoder')).href).then(async ({ MPEGDecoder }) => {
  const decoder = new MPEGDecoder();
  await decoder.ready;
  return decoder;
});
recognize(new Float32Array(1600));

async function transcribe(audio) {
  const decoder = await decoderReady;
  try {
    const result = decoder.decode(Buffer.from(audio, 'base64'));
    if (result.sampleRate !== 16000 || !result.channelData[0]) throw new Error('录音格式异常。');
    return recognize(result.channelData[0]);
  } finally {
    await decoder.reset();
  }
}
module.exports = { recognize, transcribe };
