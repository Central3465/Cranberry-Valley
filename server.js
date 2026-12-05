import express from "express"
import { createServer } from "http"
import { Server } from "socket.io"
import path from "path"
import { fileURLToPath } from "url"
import { createBotManager } from "./bot.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const app = express()
const httpServer = createServer(app)

const io = new Server(httpServer, {
    cors: { origin: "http://localhost:5173", methods: ["GET", "POST"] }
})

app.use(express.static(path.join(__dirname, "dist")))

const players = new Map()

const plots = Array.from({ length: 12 }, (_, index) => ({
    id: index,
    crop: null,
    plantedAt: null,
    stage: "empty"
}))

const GROWTH_STAGES = {
    planted: 0,
    growing: 40000, 
    mature: 80000
}

function getCropStage(plot) {
    if (!plot.crop || !plot.plantedAt) {
        return "empty"
    }

    const elapsed = Date.now() - plot.plantedAt
    if (elapsed >= GROWTH_STAGES.mature) {
        return "mature"
    }

    if (elapsed >= GROWTH_STAGES.growing) {
        return "growing"
    }

    return "planted"
}

function updateCropGrowth() {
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

setInterval(updateCropGrowth, 1000)

const PORT = process.env.PORT || 3000

const WORLD = { width: 960, height: 640 }
const MAX_PLAYERS = 10
const MAX_STEP = 30 // max distance a player may move per update
const MAX_CHAT_LENGTH = 80
const CHAT_COOLDOWN_MS = 750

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

    plot.crop = "cranberry"
    plot.plantedAt = Date.now()
    plot.stage = "planted"

    io.emit("farm:plotUpdated", plot)
    console.log(`${player.name} planted cranberries in plot ${plotId}`)
    return { ok: true }
}

function harvestPlot(player, plotId) {
    if (!Number.isInteger(plotId)) {
        return { error: "Invalid plot!"}
    }

    if (plotId < 0 || plotId >= plots.length) {
        return { error: "Invalid plot!"}
    }

    const plot = plots[plotId]

    if (!plot.crop) {
        return { error: "There's nothing to harvest!"}
    }

    const currentStage = getCropStage(plot)

    if (currentStage !== "mature") {
        if (plot.stage !== currentStage) {
            plot.stage = currentStage
            io.emit("farm:plotUpdated", { ...plot})
        }

        return { error: "These cranberries aren't ready yet!"}
    }

    const col = plotId % 4
    const row = Math.floor(plotId / 4)
    const plotX = 360 + col * 80
    const plotY = 340 + row * 75

    const distance = Math.hypot(player.x - plotX, player.y - plotY)

    if (distance > 65) {
        return { error: "Get closer to harvest!"}
    }

    const amount = 5

    player.inventory.cranberries += amount

    plot.crop = null
    plot.plantedAt = null
    plot.stage = "empty"

    io.emit("farm:plotUpdated", { ...plot })

    console.log(`${player.name} harvested ${amount} cranberries from plot ${plotId}`)

    return { ok: true, amount}
}

const botManager = createBotManager({
    io, players, plots, onPlant: (bot, plotId) => plantPlot(bot, plotId)
})

io.on("connection", (socket) => {
    console.log(`Player connected: ${socket.id}`)

    socket.on("player:join", (data) => {
        if (players.has(socket.id)) return // already joined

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

        const player = {
            id: socket.id,
            name,
            x: 480,
            y: 180,
            color,
            inventory: {
                cranberries: 0
            }
        }

        players.set(socket.id, player)

        botManager.onRealPlayerJoined()

        socket.emit("world:state", {
            players: Array.from(players.values())
        })

        socket.emit("farm:state", plots)

        socket.emit("inventory:state", player.inventory)

        socket.broadcast.emit("player:joined", player)

        if (players.size < MAX_PLAYERS) {
            botManager.refill()
        }

        console.log(`${name} joined Cranberry Valley`)
    })

    socket.on("player:move", (position) => {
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
        players.delete(socket.id)

        socket.broadcast.emit("player:left", socket.id)

        console.log(`Player disconnected: ${socket.id}`)

        botManager.refill()
    })

    socket.on("chat:message", (rawText) => {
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
        const player = players.get(socket.id)
        if (!player) return

        const result = plantPlot(player, plotId)
        if (result.error) {
            socket.emit("farm:error", result.error)
        }
    })

    socket.on("farm:harvest", (plotId) => {
        const player = players.get(socket.id)
        if (!player) return

        const result = harvestPlot(player, plotId)

        if (result.error) {
            socket.emit("farm:error", result.error)
            return
        }

        socket.emit("inventory:state", player.inventory)

        socket.emit("farm:harvested", {
            plotId,
            amount: result.amount
        })
    })
})

httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Cranberry Valley server running on port ${PORT}`)

    botManager.refill()
})
