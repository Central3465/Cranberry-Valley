import Phaser from "phaser"
import { io } from "socket.io-client"

const SERVER_URL = import.meta.env.DEV ? "http://localhost:3000" : window.location.origin

class MenuScene extends Phaser.Scene {
    constructor() {
        super("MenuScene")
    }

    create() {
        this.cameras.main.setBackgroundColor("#83b96c")

        this.add.text(480, 160, "Cranberry Valley", { fontSize: "48px", fontFamily: "Arial", fontStyle: "bold", color: "#ffffff", stroke: "#31513b", strokeThickness: 8}).setOrigin(0.5)

        this.add.text(480, 220, "A multiplayer world", { fontSize: "18px", fontFamily: "Arial", color: "#ffffff", stroke: "#31513b", strokeThickness: 4}).setOrigin(0.5)

        const buttonBg = this.add.rectangle(480, 360, 220, 70, 0x31513b).setStrokeStyle(3, 0xffffff).setInteractive({ useHandCursor: true})

        const buttonText = this.add.text(480, 360, "Play", { fontSize: "28px", fontFamily: "Arial", fontStyle: "bold", color: "#ffffff"}).setOrigin(0.5)

        this.statusText = this.add.text(480, 460, "", { fontSize: "14px", fontFamily: "Arial", color: "#fff2a6", stroke: "#31513b", strokeThickness: 3}).setOrigin(0.5)

        this.socket = io(SERVER_URL, { autoConnect: true}) // nudge server state
        this.socket.on("server:status", ({ awake}) => {
            this.statusText.setText(awake ? "Farm is active, join now!" : "Farm is sleeping")
        })

        const startGame = () => {
            buttonBg.disableInteractive()
            buttonText.setText("Waking up farm...")

            const name = (window.prompt("Welcome to Cranberry Valley! What's your name?") || "Farmer").trim().slice(0, 16) || "Farmer"

            const colorInput = (window.prompt("Pick a shirt colour in hex for example: #ff8844, leave blank for random", "") || "").trim()

            let color
            if (/^#?[0-9a-fA-F]{6}$/.test(colorInput)) {
                color = parseInt(colorInput.replace("#", ""), 16)
            } else {
                color = Math.floor(Math.random() * 0xffffff)
            }

            const wakeTimeout = setTimeout(() => {
                buttonText.setText("Play")
                buttonBg.setInteractive({ useHandCursor: true})
                this.statusText.setText("Server took too long to wake, please try again.")
            }, 8000) // this shouldnt be an issue but maybe 10 seconds?

            this.socket.once("server:status", ({ awake}) => {
                clearTimeout(wakeTimeout)
                if (!awake) {
                    this.statusText.setText("Failed to wake server.")
                    buttonBg.setInteractive({ useHandCursor: true })
                    buttonText.setText("Play")
                    return
                }
                this.socket.removeAllListeners()
                this.scene.start("FarmScene", { name, color, socket: this.socket })
            })

            this.socket.emit("server:wake", { name, color})
        }

        buttonBg.on("pointerdown", startGame)
    }
}

class FarmScene extends Phaser.Scene {
    constructor() {
        super("FarmScene")
        this.players = new Map()
        this.localPlayer = null
        this.localId = null
        this.playerName = null
        this.playerColor = 0x477cbd
        this.inheritedSocket = null
        this.lastSent = 0
        this.wasMoving = false
        this.plots = []
        this.selectedPlot = null
    }

    init(data) {
        this.playerName = data.name
        this.playerColor = data.color
        this.inheritedSocket = data.socket ?? null
    }

    create() {
        this.cameras.main.setBackgroundColor("#83b96c")
        this.players.clear()

        this.add.rectangle(150, 360, 110, 75, 0x87552f).setStrokeStyle(3, 0x604027)
        this.add.rectangle(150, 325, 125, 20, 0xc83246).setStrokeStyle(2, 0x862536)

        this.add.text(150, 355, "Market", { fontSize: "17px", fontFamily: "Arial", fontStyle: "bold", color: "#ffffff"}).setOrigin(0.5)

        this.add.text(150, 415, "F: Sell | B: Buy 5 seeds (10c)", { fontSize: "12px", color: "#ffffff", stroke: "#31513b", strokeThickness: 3}).setOrigin(0.5)

        const grass = this.add.graphics()

        for (let i = 0; i < 250; i++) {
            const x = Phaser.Math.Between(20, 940)
            const y = Phaser.Math.Between(20, 620)
            grass.fillStyle(0x6fa65e, 0.5)
            grass.fillCircle(x, y, 2)
        }

        this.add.rectangle(480, 240, 600, 65, 0xc9a477) 
        this.add.rectangle(480, 410, 390, 265, 0x638b50)
        this.add.text(480, 270, "Your Community Farm", { fontSize: "16px", fontFamily: "Arial", color: "#ffffff", fontStyle: "bold"}).setOrigin(0.5)

        for (let row = 0; row < 3; row++) {
            for (let col = 0; col < 4; col++) {
                const id = row * 4 + col
                const x = 360 + col * 80
                const y = 340 + row * 75

                const soil = this.add.rectangle(x, y, 58, 48, 0x875521).setStrokeStyle(2, 0x604027)

                soil.setInteractive({ useHandCursor: true })

                this.plots[id] = { id, soil, crop: null, cropSprite: null, stage: "empty"}

                soil.on("pointerdown", () => this.selectPlot(id))
            }
        }

        this.interactionText = this.add.text(480, 540, "Select a soil plot to start farming!", { fontSize: "15px", color: "#ffffff", backgroundColor: "#31513b", padding: { x: 12, y: 8}, stroke: "#203b29", strokeThickness: 2}).setOrigin(0.5)

        this.plantKey = this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.E)
        this.plantKey.on("down", () => this.interactWithPlot())

        this.add.text(24, 20, "Cranberry Valley", { fontSize: "26px", fontFamily: "Arial", fontStyle: "bold", color: "#ffffff", stroke: "#31513b", strokeThickness: 5})
        this.playerCount = this.add.text(26, 56, "Connecting...", { fontSize: "14px", color: "#ffffff",  stroke: "#31513b", strokeThickness: 3})

        this.add.rectangle(800, 42, 300, 46, 0x31513b, 0.9).setDepth(19)
        this.inventoryText = this.add.text(670, 29, `🍒0   🪙0   🌱5`, { fontSize: "17px", fontFamily: "Arial", color: "#ffffff", fontStyle: "bold"}).setDepth(20)

        this.add.text(480, 610, "WASD / Arrow Keys to move", { fontSize: "13px", color: "#ffffff", stroke: "#31513b", strokeThickness: 3}).setOrigin(0.5)

        this.cursors = this.input.keyboard.createCursorKeys()
        this.keys = this.input.keyboard.addKeys("W,A,S,D")

        this.sellKey = this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.F)
        this.sellKey.on("down", () => {
            if (this.chatTyping) return
            if (!this.socket.connected) return

            this.socket.emit("market:sell")
        })

        this.buySeedsKey = this.input.keyboard.addKey(Phaser.Input.Keyboard.KeyCodes.B)
        this.buySeedsKey.on("down", () => {
            if (this.chatTyping || !this.socket.connected) return

            this.socket.emit("market:buySeeds")
        })

        this.showNotification = (message) => {
            const notification = this.add.text(480, 105, message, { fontSize: "16px", color: "#ffffff", backgroundColor: "#31513b", padding: { x: 12, y: 8}}).setOrigin(0.5)
            this.tweens.add({ targets: notification, alpha: 0, y: 85, delay: 1800, duration: 500, onComplete: () => notification.destroy()})
        }

        this.connectionStatus = this.add.text(26, 82, "Connecting...", { fontSize: "13px", color: "#fff2a6", stroke: "#31513b", strokeThickness: 3})

        this.weatherText = this.add.text(24, 112, "Sunny", { fontSize: "15px", fontFamily: "Arial", color: "#ffffff", stroke: "#31513b", strokeThickness: 3})

        this.priceText = this.add.text(24, 136, "Price: 2", { fontSize: "13px", fontFamily: "Arial", color: "#fff2a6", stroke: "#31513b", strokeThickness: 3})

        this.leaderboardBg = this.add.rectangle(850, 120, 190, 120, 0x31513b, 0.85).setDepth(19)
        this.leaderboardTitle = this.add.text(765, 68, "Top Farmers", { fontSize: "13px", fontFamily: "Arial", color: "#ffe477", fontStyle: "bold"}).setDepth(20)
        this.leaderboardText = this.add.text(765, 88, "", { fontSize: "11px", fontFamily: "Arial", color: "#ffffff", lineSpacing: 3}).setDepth(20)

        this.socket = this.inheritedSocket ?? io(SERVER_URL)

        this.socket.on("weather:state", (w) => {
            this.weatherText.setText(`${w.icon} ${w.name}`)
            if (w.key === "rainy") this.cameras.main.setBackgroundColor("#6e8fae")
            else if (w.key === "stormy") this.cameras.main.setBackgroundColor("#4a5a6b")
            else this.cameras.main.setBackgroundColor("#83b96c")
        })

        this.socket.on("market:price", ({ price }) => {
            this.priceText.setText(`Price: ${price}`)
        })

        this.socket.on("leaderboard:state", (board) => {
            this.leaderboardText.setText(board.length ? board.map((e, i) => `${i+1}. ${e.name.slice(0, 10)} - ${e.coins}c`).join("\n") : "No farmers yet")
        })

        this.socket.on("connect", () => {
            this.connectionStatus.setText("Connected")
            this.connectionStatus.setColor("#a8ffae")
            this.socket.emit("player:join", { name: this.playerName, color: this.playerColor})
        })

        this.socket.on("connect_error", (error) => {
            console.error("Multiplayer connection failed:", error.message)
            this.playerCount.setText("Connection failed. Retrying...")
        })

        this.socket.on("disconnect", () => {
            this.connectionStatus.setText("Disconnected")
            this.connectionStatus.setColor("#ffaaaa")
        })

        this.socket.io.on("reconnect_attempt", () => {
            this.connectionStatus.setText("Reconnecting...")
            this.connectionStatus.setColor("#fff2a6")
        })

        // bounce back to menu if server go sleepy sleepy
        this.socket.on("server:status", ({ awake}) => {
            if (!awake) {
                this.showNotification("The farm went to sleep!")
                this.time.delayedCall(800, () => this.scene.start("MenuScene"))
            }
        })

        this.socket.on("world:state", (world) => {
            this.localId = this.socket.id
            const liveIds = new Set(world.players.map((p) => p.id))
            for (const [id, container] of this.players) {
                if (!liveIds.has(id)) {
                    container.destroy()
                    this.players.delete(id)
                }
            }
            world.players.forEach((p) => this.addPlayer(p))
            this.localPlayer = this.players.get(this.localId)
            this.updatePlayerCount()
        })

        this.socket.on("player:joined", (player) => {
            this.addPlayer(player)
            this.updatePlayerCount()
            this.showNotification(`${player.name} joined the farm!`)
        })

        this.socket.on("player:moved", (data) => {
            const player = this.players.get(data.id)
            if (player && data.id !== this.localId) {
                player.targetX = data.x
                player.targetY = data.y
            }
        })

        this.socket.on("player:left", (id) => {
            const player = this.players.get(id)
            if (player) {
                const name = player.list[1]?.text || "Player"
                player.destroy()
                this.players.delete(id)
                this.showNotification(`${name} left the farm!`)
            }
            this.updatePlayerCount()
        })

        this.socket.on("server:full", () => {
            this.playerCount.setText("Farm is full! Try again later!")
        })

        this.socket.on("inventory:state", (inventory) => {
            this.inventoryText.setText(`🍒 ${inventory.cranberries}  🪙 ${inventory.coins}  🌱${inventory.seeds}`)
        })

        this.socket.on("farm:harvest", ({ amount }) => {
            this.showNotification(`${amount} cranberries harvested!`)
        })

        this.socket.on("market:sold", ({ amount, earnings }) => {
            this.showNotification(`Sold ${amount} cranberries for ${earnings} coins`)
        })

        this.socket.on("market:seedsBought", ({ amount, cost }) => {
            this.showNotification(`Bought ${amount} seeds for ${cost} coins!`)
        })

        this.events.once("shutdown", () => {
            this.socket.disconnect()
        })

        this.chatLog = []
        this.chatMaxLines = 6

        this.chatText = this.add.text(16, 592, "", { fontSize: "13px", fontFamily: "Arial", color: "#ffffff", stroke: "#31513b", strokeThickness: 3, lineSpacing: 3, wordWrap: { width: 400}}).setOrigin(0, 1).setDepth(20)

        this.chatInput = this.add.text(16, 600, "", { fontSize: "14px", fontFamily: "Arial", color: "#ffffff", backgroundColor: "#31513b", padding: { x: 8, y: 6}}).setDepth(20).setVisible(false)

        this.chatTyping = false
        this.chatBuffer = ""

        this.refreshChatLog = () => this.chatText.setText(this.chatLog.slice(-this.chatMaxLines).join("\n"))

        this.appendChat = (line) => {
            this.chatLog.push(line)
            if (this.chatLog.length > 50) this.chatLog.shift()
            this.refreshChatLog()
        }

        this.input.keyboard.on("keydown-ENTER", () => {
            if (!this.chatTyping) {
                this.chatTyping = true
                this.chatBuffer = ""
                this.chatInput.setText("").setVisible(true)
                return
            }
            const text = this.chatBuffer.trim()
            this.chatTyping = false
            this.chatInput.setVisible(false)
            this.chatBuffer = ""
            if (text) this.socket.emit("chat:message", text)
        })

        this.input.keyboard.on("keydown", (event) => {
            if (!this.chatTyping) return
            if (event.key === "Backspace") {
                this.chatBuffer = this.chatBuffer.slice(0, -1)
            } else if (event.key === "Enter" || event.key === "Escape") {
                return
            } else if (event.key.length === 1 && this.chatBuffer.length < 80) {
                this.chatBuffer += event.key
            }
            this.chatInput.setText("> " + this.chatBuffer)
        })

        this.socket.on("chat:message", ({ id, name, text, color}) => {
            const prefix = id === this.localId ? "You" : name
            const c = color ?? 0x477cbd
            const square = this.pickSquare(c)
            this.appendChat(`${square} ${prefix}: ${text}`)
        })

        this.socket.on("farm:state", (plots) => plots.forEach((p) => this.updatePlot(p)))
        this.socket.on("farm:plotUpdated", (plot) => this.updatePlot(plot))
        this.socket.on("farm:error", (message) => this.interactionText.setText(message))

        if (this.socket.connected) {
            this.connectionStatus.setText("Connected")
            this.connectionStatus.setColor("#a8ffae")
            this.socket.emit("player:join", { name: this.playerName, color: this.playerColor})
        }
    }

    pickSquare(hex) {
        const palette = [[0x3b82f6, "🟦"], [0x22c55e, "🟩"], [0xeab308, "🟨"], [0xf97316, "🟧"], [0xef4444, "🟥"], [0xa855f7, "🟪"], [0x78350f, "🟫"], [0x111111, "⬛"], [0xffffff, "⬜"]]
        const r = (hex >> 16) & 0xff, g = (hex >> 8) & 0xff, b = hex & 0xff
        let best = "🟦", bestDist = Infinity
        for (const [p, square] of palette) {
            const pr = (p >> 16) & 0xff, pg = (p >> 8) & 0xff, pb = p & 0xff
            const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2
            if (d < bestDist) { bestDist = d; best = square }
        }
        return best
    }

    addPlayer(data) {
        const existing = this.players.get(data.id)
        if (existing) {
            existing.targetX = data.x
            existing.targetY = data.y
            return
        }

        const body = this.add.container(0,0)
        const shadow = this.add.ellipse(0, 12, 25, 10, 0x000000, 0.2)
        const legs = this.add.rectangle(0, 9, 12, 10, 0x51402f)
        const clothes = this.add.rectangle(0, 1, 19, 17, data.color ?? 0x477cbd)
        const head = this.add.circle(0, -12, 9, 0xf0c69b)
        const hat = this.add.rectangle(0, -20, 23, 6, 0xc9aa54)
        body.add([shadow, legs, clothes, head, hat])

        const name = this.add.text(0, -30, data.name, { fontSize: "13px", fontFamily: "Arial", color: "#ffffff", stroke: "#31513b", strokeThickness: 4}).setOrigin(0.5)
        const container = this.add.container(data.x, data.y, [body, name])
        container.setDepth(10)
        container.targetX = data.x
        container.targetY = data.y
        this.players.set(data.id, container)
    }

    updatePlayerCount() {
        this.playerCount.setText(`Farmers online: ${this.players.size}/10`)
    }

    update(time, delta) {
        this.players.forEach((player, id) => {
            if (id === this.localId) return
            player.x = Phaser.Math.Linear(player.x, player.targetX, 0.2)
            player.y = Phaser.Math.Linear(player.y, player.targetY, 0.2)
        })
        if (!this.localPlayer || !this.socket.connected) return

        let vx = 0; let vy = 0
        if (!this.chatTyping) {
            if (this.cursors.left.isDown || this.keys.A.isDown) vx--
            if (this.cursors.right.isDown || this.keys.D.isDown) vx++
            if (this.cursors.up.isDown || this.keys.W.isDown) vy--
            if (this.cursors.down.isDown || this.keys.S.isDown) vy++
        }

        if (vx === 0 && vy === 0) {
            if (this.wasMoving) { this.sendPosition(time); this.wasMoving = false }; return
        }

        this.wasMoving = true
        const direction = new Phaser.Math.Vector2(vx, vy).normalize()
        const speed = 180
        this.localPlayer.x += direction.x * speed * delta / 1000
        this.localPlayer.y += direction.y * speed * delta / 1000
        this.localPlayer.x = Phaser.Math.Clamp(this.localPlayer.x, 20, 940)
        this.localPlayer.y = Phaser.Math.Clamp(this.localPlayer.y, 20, 620)
        if (time - this.lastSent > 50) this.sendPosition(time)
    }

    sendPosition(time) {
        this.socket.emit("player:move", { x: this.localPlayer.x, y: this.localPlayer.y})
        this.lastSent = time
    }

    selectPlot(id) {
        const plot = this.plots[id]
        if (!plot) return
        this.plots.forEach((item) => item.soil.setStrokeStyle(2, 0x604027))
        this.selectedPlot = id
        plot.soil.setStrokeStyle(3, 0xffe477)

        if (plot.crop === null) {
            this.interactionText.setText("Press E to plant a cranberry seed!")
        } else {
            const messages = {
                planted: "Cranberry seedling is growing...",
                growing: "Cranberries are growing!",
                mature: "Press E to harvest cranberries"
            }
            this.interactionText.setText(messages[plot.stage] || "Occupied plot")
        }
    }

    interactWithPlot() {
        if (this.chatTyping) return
        if (this.selectedPlot === null) return
        const plot = this.plots[this.selectedPlot]
        if (!plot) return
        if (plot.crop === null) {
            this.socket.emit("farm:plant", this.selectedPlot)
        } else if (plot.stage === "mature") {
            this.socket.emit("farm:harvest", this.selectedPlot)
        } else {
            this.interactionText.setText("These cranberries are still growing!")
        }
    }

    updatePlot(data) {
        const plot = this.plots[data.id]
        if (!plot) return
        plot.crop = data.crop
        plot.stage = data.stage
        plot.plantedAt = data.plantedAt

        if (plot.cropSprite) { plot.cropSprite.destroy(); plot.cropSprite = null}

        if (!data.crop) {
            plot.stage = "empty"
            plot.plantedAt = null
            if (this.selectedPlot === data.id) this.interactionText.setText("Harvest complete! Press E to plant again!")
            return
        }

        const plant = this.add.container(plot.soil.x, plot.soil.y - 2)
        const stem = this.add.rectangle(0, 0, 4, 15, 0x438b43)
        plant.add(stem)

        if (data.stage === "planted") {
            const left = this.add.ellipse(-6, -5, 12, 7, 0x62bd59)
            const right = this.add.ellipse(6, -5, 12, 7, 0x62bd59)
            left.setRotation(-0.5); right.setRotation(0.5)
            plant.add([left, right])
        } else if (data.stage === "growing") {
            const leaves = [[-10, -5, -0.5], [10, -5, 0.5], [-7, -13, -0.7], [7, -13, 0.7]]
            leaves.forEach(([x,y,rotation]) => {
                const leaf = this.add.ellipse(x, y, 16, 9, 0x398d43)
                leaf.setRotation(rotation)
                plant.add(leaf)
            })
        } else if (data.stage === "mature") {
            const leaves = [[-11, -5, -0.5], [11, -5, 0.5], [-9, -14, -0.7], [0, -14, 0.7], [0, -19, 0]]
            leaves.forEach(([x, y, rotation]) => {
                const leaf = this.add.ellipse(x, y, 17, 11, 0x287d39)
                leaf.setRotation(rotation)
                plant.add(leaf)
            })
            const berries = [[-7, -7], [8, -9], [0, -16], [-12, -17], [11, -19]]
            berries.forEach(([x, y]) => {
                const berry = this.add.circle(x, y, 4, 0xc82346)
                berry.setStrokeStyle(1, 0x862536)
                plant.add(berry)
            })
        }

        plant.setDepth(5)
        plot.cropSprite = plant

        if (this.selectedPlot === data.id) {
            const labels = {
                planted: "Cranberry seedling", 
                growing: "Cranberries are growing!",
                mature: "Cranberries are ready to harvest"
            }
            this.interactionText.setText(labels[data.stage] || "Cranberry crop")
        }
    }
}

export function startGame() {
    new Phaser.Game({
        type: Phaser.AUTO,
        parent: "game", 
        width: 960,
        height: 640,
        backgroundColor: "#83b96c",
        pixelArt: true,
        scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH},
        scene: [MenuScene, FarmScene]
    })
}