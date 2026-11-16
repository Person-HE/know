const { app, BrowserWindow } = require('electron');
const path = require('path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    title: 'Know 知识库',
    backgroundColor: '#1c1b19',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });
  // 直接加载 Vite dev server
  win.loadURL('http://localhost:5173');
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
