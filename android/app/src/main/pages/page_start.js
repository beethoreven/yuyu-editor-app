// 每個頁面開始之前由原生層執行。這幾種連線不會經過原生層的請求檢查，視訊通話的連線連網頁的連線限制都不管。
// App 都沒有用到，直接拿掉。
for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebSocket', 'WebTransport']) delete globalThis[name];
