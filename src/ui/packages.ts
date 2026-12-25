import type { Credit } from '../assets/catalog';
import sdk from '../../node_modules/@anthropic-ai/sdk/LICENSE?raw';
import capacitor from '../../node_modules/@capacitor/core/LICENSE?raw';
import transitions from '../../node_modules/gl-transitions/LICENSE?raw';
import lucide from '../../node_modules/lucide-react/LICENSE?raw';
import mediabunny from '../../node_modules/mediabunny/LICENSE?raw';
import esrgan from '../assets/licenses/real-esrgan.txt?raw';
import mediapipe from '../../node_modules/@mediapipe/tasks-vision/LICENSE?raw';
import opencc from '../../node_modules/opencc-js/LICENSE?raw';
import react from '../../node_modules/react/LICENSE?raw';

export const PACKAGES: Credit[] = [
  { name: 'mediabunny', author: 'Vanilagy', license: 'MPL-2.0', url: 'https://github.com/Vanilagy/mediabunny', text: mediabunny },
  { name: 'gl-transitions', author: 'gre 與各轉場作者', license: 'MIT、BSD', url: 'https://github.com/gl-transitions/gl-transitions', text: transitions },
  { name: 'React', author: 'Meta', license: 'MIT', url: 'https://github.com/facebook/react', text: react },
  { name: 'Lucide', author: 'Lucide Contributors', license: 'ISC', url: 'https://github.com/lucide-icons/lucide', text: lucide },
  { name: 'opencc-js', author: 'nk2028、OpenCC', license: 'MIT、Apache-2.0', url: 'https://github.com/nk2028/opencc-js', text: opencc },
  { name: 'Capacitor', author: 'Ionic', license: 'MIT', url: 'https://github.com/ionic-team/capacitor', text: capacitor },
  { name: 'Anthropic SDK', author: 'Anthropic', license: 'MIT', url: 'https://github.com/anthropics/anthropic-sdk-typescript', text: sdk },
  { name: 'Electron', author: 'OpenJS Foundation、GitHub', license: 'MIT', url: 'https://github.com/electron/electron' },
  { name: 'MediaPipe', author: 'Google', license: 'Apache-2.0', url: 'https://github.com/google-ai-edge/mediapipe', text: mediapipe },
  { name: 'ONNX Runtime', author: 'Microsoft', license: 'MIT', url: 'https://github.com/microsoft/onnxruntime' },
  { name: 'Real-ESRGAN 模型', author: 'Xintao Wang', license: 'BSD-3-Clause', url: 'https://github.com/xinntao/Real-ESRGAN', text: esrgan },
  { name: 'whisper.cpp', author: 'The ggml authors', license: 'MIT', url: 'https://github.com/ggml-org/whisper.cpp' },
  { name: 'Whisper 模型', author: 'OpenAI', license: 'MIT', url: 'https://github.com/openai/whisper' },
  { name: 'Breeze ASR 25 模型', author: 'MediaTek Research', license: 'Apache-2.0', url: 'https://huggingface.co/MediaTek-Research/Breeze-ASR-25' },
];
