const { app, BrowserWindow, ipcMain, screen, desktopCapturer, shell, Tray, Menu } = require("electron")
const path = require("path")
const fs = require("fs")

app.whenReady().then(() => {
    const window = new BrowserWindow({
        frame : false,
        transparent: true,
        show:false,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
        }
    })

    const iconPath = path.join(__dirname, "assets", "cameraBtn.png")
    const tray = new Tray(iconPath)
    tray.on("click", () => {
        if(window.isVisible()) {
            window.hide()
        } else {
            window.show()
        }
    })

    const menuTemplate = [
        {
            label: "Quit",
            click: () => {
                app.quit()
            }
        }
    ]

    const contextMenu = Menu.buildFromTemplate(menuTemplate)
    tray.setContextMenu(contextMenu)


    window.loadFile("index.html")

    ipcMain.on("capture-screen", async () => {
        const { width, height } = screen.getPrimaryDisplay().workAreaSize
        const screens = await desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: { width, height }
        })

        const img = screens[0].thumbnail.toPNG()
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-")
        const filename = `screenshot-${timestamp}.png`
        const filepath = path.join(app.getPath("desktop"), filename)

        fs.writeFile(filepath, img, (err) => {
            shell.openExternal(`file://${filepath}`)
        })
    })
})