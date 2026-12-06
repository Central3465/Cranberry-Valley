import express from "express"
import { createServer } from "http"
import { Server } from "socket.io"
import path from "path"
import { fileURLToPath } from "url"
import { createBotManager } from "./bot.js"
import fs from "fs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const app = express()
const httpServer = createServer(app)

const io = new Server(httpServer, {
    cors: { origin: "http://localhost:5173", methods: ["GET", "POST"]}
})

app.use(express.static(path.join(__dirname, "dist")))

const players = new Map()

const SAVE_FILE = path.join(__dirname, "saves.json")

let savedEconomies = {}
try {
    if (fs.existsSync(SAVE_FILE)) {
        savedEconomies = JSON.parse(fs.readFileSync(SAVE_FILE, "utf8"))
    }
} catch (err) {
    console.error("Failed to load saved:", err.message)
    savedEconomies = {}
}

function persistEconomies() {
    try {
        const snapshot = {}
        for (const player of players.values()) {
            if (player.isBot) continue
            snapshot[player.name] = {
                cranberries: player.inventory.cranberries,
                coins: player.inventory.coins,
                seeds: player.inventory.seeds
            }
        }
        // keep old saved for offline players
        for (const [name, inv] of Object.entries(savedEconomies)) {
            if (!Object.hasOwn(snapshot, name)) snapshot[name] = inv
        }
        savedEconomies = snapshot
        fs.writeFileSync(SAVE_FILE, JSON.stringify(snapshot, null, 2))
    } catch (err) {
        console.error("Failed to save economies:", err.message)
    }
}

setInterval(persistEconomies, 15000)

const WEATHER = {
    sunny: { name: "Sunny", growthMul: 1.0, yieldMul: 1.0, icon: "☀️"},
    rainy: { name: "Rainy", growthMul: 1.6, yieldMul: 1.0, icon: "🌧️"},
    stormy: { name: "Stormy", growthMul: 0.7, yieldMul: 1.5, icon: "⛈️"},
}

let currentWeather = "sunny"
let weatherTimer = null

function setWeather(key) {
    if (!WEATHER[key]) return
    currentWeather = key
    io.emit("weather:state", {
        key, 
        ...WEATHER[key]
    })
    console.log(`Weather is now ${WEATHER[key].name}`)
}

function startWeatherLoop() {
    if (weatherTimer) return
    setWeather("sunny")
    weatherTimer = setInterval(() => {
        if (!serverAwake) return
        const keys = Object.keys(WEATHER)
        const next = keys[Math.floor(Math.random() * keys.length)]
        setWeather(next)
    }, 45000)
}

function stopWeatherLoop() {
    if (weatherTimer) {
        clearInterval(weatherTimer)
        weatherTimer = null
    }
}

let marketPrice = 2 // base price
let priceTimer = null

function startPriceLoop() {
    if (priceTimer) return
    priceTimer = setInterval(() => {
        if (!serverAwake) return
        marketPrice = 1 + Math.floor(Math.random() * 5) // fluctuate 1.5
        io.emit("market:price", { price: marketPrice})
        console.log(`Market price is now ${marketPrice} coins per cranberry`)
    }, 30000)
}

function stopPriceLoop() {
    if (priceTimer) {
        clearInterval(priceTimer)
        priceTimer = null
    }
}

function computeLeaderboard() {
    return Array.from(players.values()).filter((p) => !p.isBot)
        .map((p) => ({ name: p.name, coins: p.inventory.coins, cranberries: p.inventory.cranberries }))
        .sort((a, b) => b.coins - a.coins)
        .slice(0, 5)
}

function broadcastLeaderboard() {
    io.emit("leaderboard:state", computeLeaderboard())
}

setInterval(broadcastLeaderboard, 5000)

function getGrowthMultiplier() {
    return WEATHER[currentWeather].growthMul
}

function getYieldMultiplier() {
    return WEATHER[currentWeather].yieldMul
}

let plots = []

const GROWTH_STAGES = {
    planted: 0,
    growing: 40000, 
    mature: 80000,
}

let growthInterval = null
let serverAwake = false

function getCropStage(plot) {
    if (!plot.crop || !plot.plantedAt) {
        return "empty"
    }

    const mul = getGrowthMultiplier()
    const elapsed = (Date.now() - plot.plantedAt) * mul
    if (elapsed >= GROWTH_STAGES.mature) {
        return "mature"
    }
    if (elapsed >= GROWTH_STAGES.growing) {
        return "growing"
    }
    return "planted"
}

function updateCropGrowth() {
    if (!serverAwake) return
    let changed = false

    plots.forEach((plot) => {
        if (!plot.crop) return

        const newStage = getCropStage(plot)

        if (plot.stage !== newStage) {
            plot.stage = newStage
            changed = true

            console.log(`Plot ${plot.id} is now ${newStage}`)
        }
    })

    if (changed) {
        io.emit("farm:state", plots)
    }
}

const PORT = process.env.PORT || 3000

const WORLD = { width: 960, height: 640}
const MAX_PLAYERS = 10
const MAX_STEP = 30
const MAX_CHAT_LENGTH = 80
const CHAT_COOLDOWN_MS = 750

function generateFarm() {
    plots = Array.from({ length: 12}, (_, index) => ({
        id: index,
        crop: null,
        plantedAt: null,
        stage: "empty"
    }))
}

function plantPlot(player, plotId) {
    if (!Number.isInteger(plotId)) return { error: "Invalid plot"}
    if (plotId < 0 || plotId >= plots.length) return { error: "Invalid plot"}

    const plot = plots[plotId]
    if (plot.crop !== null) return { error: "This plot is already occupied!"}

    const col = plotId % 4
    const row = Math.floor(plotId / 4)
    const plotX = 360 + col * 80
    const plotY = 340 + row * 75
    const distance = Math.hypot(player.x - plotX, player.y - plotY)

    if (distance > 65) return { error: "You need to get closer to this plot!"}

    if (!player.isBot && player.inventory.seeds <= 0) {
        return { error: "You need more seeds! Visit the market!"}
    }

    if (!player.isBot) {
        player.inventory.seeds--
        persistEconomies()
    }

    plot.crop = "cranberry"
    plot.plantedAt = Date.now()
    plot.stage = "planted"

    io.emit("farm:plotUpdated", plot)
    console.log(`${player.name} planted cranberries in plot ${plotId}`)
    return { ok: true}
}

function harvestPlot(player, plotId) {
    if (!Number.isInteger(plotId)) return { error: "Invalid plot!"}
    if (plotId < 0 || plotId >= plots.length) return { error: "Invalid plot!"}

    const plot = plots[plotId]

    if (!plot.crop) return { error: "There's nothing to harvest!"}

    const currentStage = getCropStage(plot)

    if (currentStage !== "mature") {
        if (plot.stage !== currentStage) {
            plot.stage = currentStage
            io.emit("farm:plotUpdated", {...plot})
        }
        return { error: "These cranberries aren't ready yet!"}
    }

    const col = plotId % 4
    const row = Math.floor(plotId / 4)
    const plotX = 360 + col * 80
    const plotY = 340 + row * 75
    const distance = Math.hypot(player.x - plotX, player.y - plotY)

    if (distance > 65) return { error: "Get closer to harvest!"}

    const baseAmount = 5
    const amount = Math.max(1, Math.round(baseAmount * getYieldMultiplier()))
    player.inventory.cranberries += amount

    plot.crop = null
    plot.plantedAt = null
    plot.stage = "empty"

    io.emit("farm:plotUpdated", {...plot})
    console.log(`${player.name} harvested ${amount} cranberries from plot ${plotId}`)
    return { ok: true, amount}
}

function sellCranberries(player) {
    const MARKET = { x: 150, y: 360}
    const distance = Math.hypot(player.x - MARKET.x, player.y - MARKET.y)
    if (distance > 75) {
        return { error: "You need to visit the market!"}
    }

    const amount = player.inventory.cranberries
    if (amount <= 0 ) {
        return { error: "You don't have any cranberries to sell!"}
    }

    const earnings = amount * marketPrice
    player.inventory.cranberries = 0
    player.inventory.coins += earnings

    persistEconomies()
    console.log(`${player.name} sold ${amount} cranberries for ${earnings} coins (price=${marketPrice})`)
    return { ok: true, amount, earnings}
}

function buySeeds(player) {
    const MARKET = { x: 150, y: 360 }
    const distance = Math.hypot(player.x - MARKET.x, player.y - MARKET.y)

    if (distance > 75) {
        return { error: "You need to visit the market!"}
    }

    const COST = 10
    const AMOUNT = 5

    if (player.inventory.coins < COST) {
        return { error: "You need 10 coins to buy seeds!"}
    }

    player.inventory.coins -= COST
    player.inventory.seeds += AMOUNT

    persistEconomies()

    return { ok: true, amount: AMOUNT, cost: COST}
}

const botManager = createBotManager({
    io, players, plots: { filter: (fn) => plots.filter(fn), get length() { return plots.length }}, onPlant: (bot, plotId) => plantPlot(bot, plotId)
})

function wakeServer() {
    if (serverAwake) return
    serverAwake = true

    generateFarm()
    botManager.wake()

    if (!growthInterval) {
        growthInterval = setInterval(updateCropGrowth, 1000)
    }
    startWeatherLoop()
    startPriceLoop()
    broadcastLeaderboard()
    console.log("Server woke up, generated farm")
}

function sleepServer() {
    if (!serverAwake) return
    serverAwake = false

    if (growthInterval) {
        clearInterval(growthInterval)
        growthInterval = null
    }

    persistEconomies()
    stopWeatherLoop()
    stopPriceLoop()
    botManager.sleep()
    plots = []
    players.clear()
    console.log("Server is sleeping, farm has been cleared")
}

io.on("connection", (socket) => {
    console.log(`Client connected: ${socket.id}`)

    socket.emit("server:status", { awake: serverAwake })

    socket.on("server:status", () => {
        socket.emit("server:status", { awake: serverAwake })
    })

    socket.on("server:wake", (data) => {
        wakeServer()

        socket.emit("server:status", { awake: true })
        handleJoin(socket, data)
    })

    socket.on("player:join", (data) => {
        if (!serverAwake) {
            socket.emit("server:status", { awake: false })
            return
        }
        handleJoin(socket, data)
    })

    socket.on("player:move", (position) => {
        if (!serverAwake) return

        const player = players.get(socket.id)

        if (!player) return

        if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y)) return

        const targetX = Math.max(20, Math.min(WORLD.width - 20, position.x))
        const targetY = Math.max(20, Math.min(WORLD.height - 20, position.y))

        const dx = targetX - player.x
        const dy = targetY - player.y
        const dist = Math.hypot(dx, dy)

        if (dist > MAX_STEP) {
            const scale = MAX_STEP / dist
            player.x += dx * scale
            player.y += dy * scale 
        } else {
            player.x = targetX
            player.y = targetY
        }

        socket.broadcast.emit("player:moved", {
            id: socket.id,
            x: player.x, 
            y: player.y
        })
    })

    socket.on("disconnect", () => {
        const player = players.get(socket.id)
        const wasHuman = player && !player.isBot

        players.delete(socket.id)
        persistEconomies()
        socket.broadcast.emit("player:left", socket.id)
        console.log(`Client disconnected: ${socket.id}`)

        if (!serverAwake) return

        const humanCount = Array.from(players.values()).filter((p) => !p.isBot).length
        if (wasHuman && humanCount === 0) {
            sleepServer()
            return
        }

        botManager.refill()
    })

    socket.on("chat:message", (rawText) => {
        if (!serverAwake) return

        const player = players.get(socket.id)
        if (!player) return

        const text = typeof rawText === "string" ? rawText.trim().slice(0, MAX_CHAT_LENGTH) : ""
        if (!text) return

        const now = Date.now()

        if (now - (socket.lastChatAt || 0) < CHAT_COOLDOWN_MS) return
        socket.lastChatAt = now

        io.emit("chat:message", { id: player.id, name: player.name, color: player.color, text})
    })

    socket.on("farm:plant", (plotId) => {
        if(!serverAwake) return

        const player = players.get(socket.id)
        if (!player) return

        const result = plantPlot(player, plotId)
        if (result.error) socket.emit("farm:error", result.error)
    })

    socket.on("farm:harvest", (plotId) => {
        if (!serverAwake) return

        const player = players.get(socket.id)
        if (!player) return

        const result = harvestPlot(player, plotId)
        if (result.error) { socket.emit("farm:error", result.error); return}

        socket.emit("inventory:state", player.inventory)
        socket.emit("farm:harvest", { plotId, amount: result.amount})
    })

    socket.on("market:sell", () => {
        if (!serverAwake) return

        const player = players.get(socket.id)
        if (!player) return

        const result = sellCranberries(player)

        if (result.error) {
            socket.emit("farm:error", result.error)
            return
        }

        socket.emit("inventory:state", player.inventory)

        socket.emit("market:sold", {
            amount: result.amount,
            earnings: result.earnings
        })
    })

    socket.on("market:buySeeds", () => {
        if (!serverAwake) return

        const player = players.get(socket.id)
        if (!player) return

        const result = buySeeds(player)

        if (result.error) {
            socket.emit("farm:error", result.error)
            return
        }

        socket.emit("inventory:state", player.inventory)
        socket.emit("market:seedsBought", result)
    })
})

function sendState(socket) {
    const player = players.get(socket.id)
    socket.emit("world:state", { players: Array.from(players.values())})
    socket.emit("farm:state", plots)
    socket.emit("inventory:state", player.inventory)
    socket.emit("weather:state", { key: currentWeather, ...WEATHER[currentWeather]})
    socket.emit("market:price", { price: marketPrice })
    socket.emit("leaderboard:state", computeLeaderboard())
}

function handleJoin(socket, data) {
    if (players.has(socket.id)) {
        sendState(socket)
        return
    }

    const humanCount = Array.from(players.values()).filter((p) => !p.isBot).length
    if (humanCount >= MAX_PLAYERS) {
        socket.emit("server:full")
        socket.disconnect(true)
        return
    }

    const rawName = typeof data === "string" ? data : data?.name
    const rawColor = typeof data === "object" ? data?.color : undefined

    const name = typeof rawName === "string" ? rawName.trim().slice(0, 16) || "Farmer" : "Farmer"

    let color = Math.floor(Math.random() * 0xffffff)
    if (Number.isInteger(rawColor) && rawColor >= 0 && rawColor <= 0xffffff) {
        color = rawColor
    }

    const saved = (Object.hasOwn(savedEconomies, name) && savedEconomies[name]) || { cranberries: 0, coins: 0, seeds: 5}

    const player = {
        id: socket.id,
        name,
        x: 480, 
        y: 180,
        color,
        inventory: {
            cranberries: saved.cranberries,
            coins: saved.coins,
            seeds: saved.seeds ?? 5
        }
    }

    players.set(socket.id, player)

    botManager.onRealPlayerJoined()

    sendState(socket)

    socket.broadcast.emit("player:joined", player)

    if (players.size < MAX_PLAYERS) {
        botManager.refill()
    }

    console.log(`${name} joined the server`)
}

httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT} - currently sleeping`)
})