const BOT_NAMES = [
    "Charlie Kirk", "Donald Trump", "Rachael the Rabbit", "Spaghetti", "Sam Altman", "Hanlin Bai", "Kim Jong Un", "Jensen Huang", "Alice Huang", "Bob"
]

const BOT_CHAT = [
    "These cranberries are looking good!",
    "Anyone got a spare watering can?",
    "Beautiful day on the farm",
    "I think my plot is almost ready...",
    "I got spymogged by a chinese spy",
    "Fresh cranberries soon!",
    "Hanlin Bai is the best!",
    "Just planted another seed!",
    "Love this community farm!",
    "My boots are muddy again...",
    "Back to work, farmers!",
    "GTA 6 is out!"
]

const BOT_COLOURS = [
    0x3b82f6, 0x22c55e, 0xeab308, 0xf97316, 0xef4444, 0xa855f7, 0x78350f, 0x111111
]

const WORLD = { width: 960, height: 640 }

function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)]
}

export function createBotManager({ io, players, plots, onPlant}) {
    const TARGET_POPULATION = 10
    const bots = new Map()
    const timers = new Set()

    let nextBotId = 1
    let awake = false

    const schedule = (fn, minMs, maxMs) => {
        if (!awake) return null
        const delay = minMs + Math.random() * (maxMs - minMs)
        const t = setTimeout(() => {
            timers.delete(t)
            if (awake) fn()
        }, delay)
        timers.add(t)
        return t
    }

    const botId = () => `bot:${nextBotId++}`

    const randomSpawn = () => ({
        x: 60 + Math.random() * (WORLD.width - 120),
        y: 60 + Math.random() * (WORLD.height - 120)
    })

    function botSay(bot) {
        if (!awake) return
        const text = pick(BOT_CHAT)
        const now = Date.now()
        if (now - (bot.lastChatAt || 0) < 750) return
        bot.lastChatAt = now
        io.emit("chat:message", {
            id: bot.id,
            name: bot.name,
            color: bot.color,
            text
        })
    }

    function botTryPlant(bot) {
        if (!awake) return
        const empties = plots.filter((p) => p.crop === null)
        if (!empties.length) return
        const plot = pick(empties)

        const col = plot.id % 4
        const row = Math.floor(plot.id / 4)
        const plotX = 360 + col * 80
        const plotY = 340 + row * 75
        const distance = Math.hypot(bot.x - plotX, bot.y - plotY)

        if (distance > 65) {
            botMoveTowards(bot, plotX, plotY)
            return
        }

        onPlant(bot, plot.id)
    }

    function botMoveTowards(bot, tx, ty) {
        if (!awake) return
        const dx = tx - bot.x
        const dy = ty - bot.y
        const dist = Math.hypot(dx, dy)
        if (dist < 1) return

        const step = Math.min(30, dist)
        const nx = bot.x + (dx / dist) * step
        const ny = bot.y + (dy / dist) * step

        const cx = Math.max(20, Math.min(WORLD.width - 20, nx))
        const cy = Math.max(20, Math.min(WORLD.height - 20, ny))
        bot.x = cx
        bot.y = cy

        io.emit("player:moved", { id: bot.id, x: bot.x, y: bot.y})
    }

    function botWander(bot) {
        if (!awake) return
        const spawn = randomSpawn() // choose random destination
        bot.targetX = spawn.x
        bot.targetY = spawn.y

        let steps = 0
        const tick = () => {
            if (!bots.has(bot.id)) return
            botMoveTowards(bot, bot.targetX, bot.targetY)
            steps++
            const arrived = Math.hypot(bot.x - bot.targetX, bot.y - bot.targetY) < 20
            if (arrived || steps > 12) {
                schedule(() => botWander(bot), 1500, 4000)
            } else {
                schedule(tick, 120, 260)
            }
        }
        tick()
    }

    function spawnBot() {
        if (!awake) return null

        const usedNames = new Set(Array.from(bots.values()).map((b) => b.name))
        const freeNames = BOT_NAMES.filter((n) => !usedNames.has(n))

        let name
        if (freeNames.length > 0) {
            name = pick(freeNames)
        } else {
            let suffix = 2
            name = `${pick(BOT_NAMES)} ${suffix}`
            while (usedNames.has(name)) {
                suffix++
                name = `${pick(BOT_NAMES)} ${suffix}`
            }
        }

        const id = botId()
        const spawn = randomSpawn()
        const bot = {
            id,
            name,
            color: pick(BOT_COLOURS),
            x: spawn.x,
            y: spawn.y,
            isBot: true,
            lastChatAt: 0
        }
        bots.set(id, bot)
        players.set(id, bot)

        io.emit("player:joined", bot)

        schedule(() => botWander(bot), 500, 1500)
        schedule(() => botSay(bot), 2000, 6000)

        const loop = () => {
            if (!awake || !bots.has(bot.id)) return
            if (Math.random() < 0.5) botSay(bot)
            else botTryPlant(bot)
            schedule(loop, 5000, 120000)
        }
        schedule(loop, 4000, 9000)

        return bot
    }

    function removeBot() {
        const first = bots.keys().next()
        if (first.done) return
        const id = first.value
        const bot = bots.get(id)
        bots.delete(id)
        players.delete(id)
        io.emit("player:left", id)
        return bot
    }

    function refill() {
        if (!awake) return
        while (players.size < TARGET_POPULATION) {
            if (!spawnBot()) break
        }
    }

    function onRealPlayerJoined() {
        if (!awake) return
        if (players.size > TARGET_POPULATION || bots.size > 0) {
            removeBot() // make space for humans
        }
    }

    function wake() {
        awake = true
    }

    function sleep() {
        awake = false
        timers.forEach((t) => clearTimeout(t))
        timers.clear()
        bots.forEach((_, id) => {
            players.delete(id)
        })
        bots.clear()
    }

    return { wake, sleep, refill, onRealPlayerJoined, getBotCount: () => bots.size, isAwake: () => awake}
}