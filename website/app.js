const { app, BrowserWindow, session, BrowserView, ipcMain, Menu, shell } = require('electron')
const fs = require('fs');
const appServer = require('./app/server.js')
const { fork } = require('child_process')
const path = require('path');

const localJs = fork(`${__dirname}/app/local.js`)
process.on('exit', () => {
  localJs.kill()
})

let win, browserViewContent

const navHeight = 28

var template = [{
  label: "Application",
  submenu: [
      { label: "About", selector: "orderFrontStandardAboutPanel:" },
      { type: "separator" },
      { label: "Quit", accelerator: "Command+Q", click: function() { app.quit() }}
  ]}, {
  label: "Edit",
  submenu: [
      { label: "Copy", accelerator: "CmdOrCtrl+C", selector: "copy:" },
      { type: "separator" },
      { label: "Back", accelerator: "CmdOrCtrl+Left", click: function() { goBack() } },
      { label: "Forward", accelerator: "CmdOrCtrl+Right", click: function() { goForward() } },
  ]}
];

const focusWindow = () => { 
  // Nudge Z-order on Windows: briefly set always-on-top, then revert
  win.setAlwaysOnTop(true)
  
  win.focus()

  setTimeout(() => {
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(false)
  }, 300)
}

Menu.setApplicationMenu(Menu.buildFromTemplate(template));

const checkSingleInstance = (fullAppName) => {
  const additionalData = { uuid: fullAppName }
  const gotTheLock = app.requestSingleInstanceLock(additionalData)

  //  quit the second instance
  if (!gotTheLock) {
    app.quit();
    return false;
  }

  app.on('second-instance', (event, argv) => {
    // Someone tried to run a second instance, we should focus our window.
    if (win) {
      if (win.isMinimized()) win.restore()
      if (!win.isVisible()) win.show()
      focusWindow();
      navigateToProcessURL(argv);
    }
  });

  return true;
}

const navigateToProcessURL = (argv = process.argv) => {
  let url = "/docs";
  const args = require('minimist')(argv.slice(1))
  const startUrl = args.startUrl || args.starturl
  if (startUrl) {
    url = startUrl
  }
  
  if (appServer.url && browserViewContent) {
    console.info(`${appServer.url}${url}`)
    browserViewContent.webContents.loadURL(`${appServer.url}${url}`)
  }
}
const userDataPath = app.getPath('userData');
const versionFile = path.join(userDataPath, 'version.json');

function isAppUpdated() {
  const currentVersion = app.getVersion();
  try {
    const saved = JSON.parse(fs.readFileSync(versionFile));
    if (saved.version !== currentVersion) {
      return true;
    }
  } catch (err) {
    // If the file doesn't exist or can't be parsed, treat it as an update
    return true;
  }
  return false;
}

function saveCurrentVersion() {
  const currentVersion = app.getVersion();
  fs.writeFileSync(versionFile, JSON.stringify({ version: currentVersion }));
}

async function clearCache() {
  try {
    await session.defaultSession.clearCache();
    console.log('Cache cleared');
  } catch (error) {
    console.error('Error clearing cache:', error);
  }

  // Chromium keeps this folder open for the life of the process, so removing
  // it often fails with EPERM/EBUSY on Windows. The session clear above is
  // what actually drops the HTTP cache; a locked directory is not a failure.
  const cacheDir = path.join(app.getPath('userData'), 'Cache');
  if (!fs.existsSync(cacheDir)) {
    return;
  }

  try {
    fs.rmSync(cacheDir, { recursive: true, force: true });
    console.log('Cache directory removed');
  } catch (error) {
    if (error && (error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'ENOTEMPTY')) {
      console.warn('Cache directory is in use; session cache was cleared instead');
      return;
    }
    console.error('Error removing cache directory:', error);
  }
}


const createWindow = () => {
  // Activating the window of primary instance when a second instance starts
  if (!checkSingleInstance("Avolites Manual"))
    return false;

  // Create the browser window.
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 550,
    minHeight: 400,
    show: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      nodeIntegration: true,
      webSecurity: true,
      contextIsolation: false,
    },
    frame: false
  })

  // content view
  browserViewContent = new BrowserView({
    backgroundColor: '#91001b',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    }
  })
  win.addBrowserView(browserViewContent)
  defaultWindowSize();

  browserViewContent.webContents.on('did-fail-load', (e, errCode, errDesc, vUrl, isMainFrame) => {
    if(isMainFrame && errCode !== -3) {
      let activeIndex = browserViewContent.webContents.getActiveIndex()
      if (browserViewContent.webContents.history && activeIndex > 0)
        browserViewContent.webContents.history[activeIndex] = browserViewContent.webContents.history[activeIndex-1]
      if(errDesc == 'ERR_INTERNET_DISCONNECTED')
        browserViewContent.webContents.loadURL(`${appServer.url}/offline.html`)
      else
        browserViewContent.webContents.loadURL(`${appServer.url}/404.html`)
    }
  })

  browserViewContent.webContents.on('will-navigate', handleExternal)
  browserViewContent.webContents.on('new-window', handleExternal)

  browserViewContent.webContents.on('did-navigate', canNavigate)
  browserViewContent.webContents.on('did-finish-load', canNavigate)

  // and load the homepage of the app.
  appServer.ready().then(() => {
    navigateToProcessURL()
    win.loadURL(`${appServer.url}/nav.html`)
  })

//  win.openDevTools();

  browserViewContent.webContents.on('dom-ready', () => {
    win.show()
    focusWindow()
    canNavigate()
  });

  browserViewContent.webContents.on('did-finish-load', function() {
    fs.readFile('./app/sources/local/app.css', "utf-8", function(error, data) {
      if(!error){
        browserViewContent.webContents.insertCSS(data);
      }
    });
  });

  win.on('closed', () => {
    // Dereference the window object, usually you would store windows
    // in an array if your app supports multi windows, this is the time
    // when you should delete the corresponding element.
    win = null
  })

  //This ridiculous fix is needed because on windows if you maximise a frameless window then the
  //width provided by windows assumes that it the border was there so the window renders the wrong size
  win.on('maximize', () => {
    const bounds = win.getBounds();
    if (bounds['x'] == -8 && bounds['y'] == -8) {
      bounds['width'] -= 16;
      bounds['height'] -= 16;
    }
    browserViewContent.setBounds({ x: 0, y: navHeight, width: bounds['width'], height: bounds['height'] - navHeight })
    browserViewContent.setAutoResize({width: false, height: false})
  });

  win.on('unmaximize', () => {
    defaultWindowSize();
  });

  win.on('will-resize', () => {
    defaultWindowSize();
  });
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(async() => {
  if (isAppUpdated()) {
    await clearCache();
    saveCurrentVersion();
  }

  createWindow()
  urlFilter()
})

app.allowRendererProcessReuse = true

// Quit when all windows are closed.
app.on('window-all-closed', () => {
  app.quit()
})

app.on('activate', () => {
  // On macOS it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
})

// external links
function handleExternal(e, reqUrl)  {
  if(!reqUrl.startsWith(appServer.url)) {
    e.preventDefault()
    shell.openExternal(reqUrl)
  }
  else {
    browserViewContent.webContents.loadURL(reqUrl)
  }
}

//Sets the window to the default resize behaviour
function defaultWindowSize() {
  let curSize = win.getSize()
  browserViewContent.setBounds({ x: 0, y: navHeight, width: curSize[0], height: curSize[1] - navHeight })
  browserViewContent.setAutoResize({width: false, height: false})
}

// redirects
function urlFilter() {
  const filterUrls = {
    css: {
      url: '/css/main.css',
      file: 'local/app.css'
    },
    highlight: {
      url: '//cdnjs.cloudflare.com/ajax/libs/highlight.js/9.12.0/styles/default.min.css',
      file: 'remote/highlight.css'
    },
    buttons: {
      url: '//buttons.github.io/buttons.js',
      file: 'remote/buttons.js'
    },
    jquery: {
      url: '//ajax.googleapis.com/ajax/libs/jquery/3.4.1/jquery.min.js',
      file: 'remote/jquery.js?v=5'
    }
  }

  const filter = {
    urls: Object.values(filterUrls).map((item) => {
      return (item.file.startsWith('local') ? `*://${appServer.host}:*` : "*:") + item.url
    })
  }

  session.defaultSession.webRequest.onBeforeRequest(filter, (details, callback) => {
    for(let filterUrl in filterUrls) {
      if(details.url.endsWith(filterUrls[filterUrl].url)) {
        callback({
          cancel: false,
          redirectURL: appServer.url + '/' + filterUrls[filterUrl].file
        })

        return
      }
    }

    callback({ cancel: true })
  })
}

// window controls
const canNavigate = () => {
  win.webContents.send('cntrl-can-back', browserViewContent.webContents.canGoBack())
  win.webContents.send('cntrl-can-forward', browserViewContent.webContents.canGoForward())
}

function goBack() {
  if(browserViewContent.webContents.canGoBack())
    browserViewContent.webContents.goBack()
}

function goForward() {
  if(browserViewContent.webContents.canGoForward())
    browserViewContent.webContents.goForward()
}

ipcMain.on("cntrl-back",(e, arg) => {
  goBack()
})

ipcMain.on("cntrl-forward", (e, arg) => {
  goForward()
})

ipcMain.on("cntrl-min", (e, arg) => {
  win.minimize()
})

ipcMain.on("cntrl-max", (e, arg) => {
  win.isMaximized() ? win.unmaximize() : win.maximize()
})

ipcMain.on("cntrl-close", (e, arg) => {
  win.close()
})
