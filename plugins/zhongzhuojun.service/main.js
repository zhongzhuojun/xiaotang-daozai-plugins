"use strict";

// Daozai evaluates this file afresh. Only the optional Node CLI at the end opens SSH.
const ENDPOINT = "http://127.0.0.1:17863/status";
const COLORS = { cpu: "#65D6C5", memory: "#F2C177", gpu: "#B59BF8", disk: "#E69AB1", network: "#86BCF4" };
const TARGET = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?(?:[A-Za-z0-9_][A-Za-z0-9_.-]*|\[[0-9A-Fa-f:]+\])$/;

function address(value) {
    const text = String(value || "").trim().replace(/^ssh\s+/i, "");
    const parsed = /^(?:-p\s+(\d+)\s+)?((?:[A-Za-z0-9_.-]+@)?(?:[A-Za-z0-9_.-]+|\[[0-9A-Fa-f:]+\]))(?::(\d+))?$/.exec(text);
    if (!parsed || !TARGET.test(parsed[2]) || text.length > 128 || (parsed[1] && parsed[3])) return null;
    const port = Number(parsed[1] || parsed[3] || 22);
    if (port < 1 || port > 65535) return null;
    return { host: parsed[2], port, id: parsed[2] + (port === 22 ? "" : ":" + port) };
}

function savedTargets(values) {
    const targets = [];
    for (let slot = 1; slot <= 4; slot++) {
        if (String(values["enable" + slot]) === "false") continue;
        const raw = String(values["host" + slot] || "").trim();
        if (!raw || raw === "未设置") continue;
        const entry = address(raw);
        if (!entry) return { issue: "第 " + slot + " 台地址无效，请填写 用户@主机 或 SSH 别名。" };
        if (targets.some(t => t.id === entry.id)) return { issue: "第 " + slot + " 台与前面的 SSH 地址重复。" };
        targets.push({ ...entry, slot });
    }
    return { targets };
}

function bounded(value, min, max) {
    return Number.isFinite(value) && value >= min && value <= max;
}

function percent(value) {
    return bounded(value, 0, 100) ? Math.round(value) + "%" : "—";
}

function size(bytes, rate) {
    if (!Number.isFinite(bytes) || bytes < 0) return "—";
    const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
    let index = 0;
    while (bytes >= 1024 && index < units.length - 1) {
        bytes /= 1024;
        index++;
    }
    const digits = index && bytes < 100 ? 1 : 0;
    return bytes.toFixed(digits) + " " + units[index] + (rate ? "/s" : "");
}

function caption(text, x, y, fontSize, color, maxWidth, bold) {
    return { text, at: [x, y], size: fontSize, fill: color, max_width: maxWidth, weight: bold ? 700 : 400 };
}

function box(x, y, width, height, r, fill) {
    return { rect: [x, y, width, height], r, fill };
}

function waiting(label, detail, state, selected) {
    const nodes = [
        caption(label, 12, 27, 16, "$text", 360, true),
        caption(detail, 12, 50, 12, "$muted", 360)
    ];
    return { status: { state, label, summary: detail }, canvas: { height: 60, nodes },
        pinned: { text: "服务器", value: label, icon: "chart" },
        storage: { selected: selected || "", records: [] } };
}

function labelFor(device, settings, index, assistant) {
    const clean = value => String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    const legacy = clean(settings["name" + (device.slot || index + 1)]);
    const name = (assistant && clean(device.name)) || (legacy !== "跟随 SSH 名称" && legacy) || device.id.split("@").pop();
    return Array.from(name).slice(0, 22).join("");
}

function makeRecord(device, previous, now) {
    const d = device;
    const record = { id: d.id, seen: previous?.seen || 0, points: [], rate: [null, null] };
    if (d.state !== "ready") return record;
    if (!Number.isInteger(d.at) || d.at < now - 100 || d.at > now + 5) return record;
    if (!(d.os === "Linux" || d.os === "macOS") || !bounded(d.cpu, 0, 100)) return record;
    const consistent = previous && d.at >= previous.seen && d.at - previous.seen <= 180;
    const points = consistent && Array.isArray(previous.points) ? previous.points.filter(x => bounded(x, 0, 100)).slice(-24) : [];
    if (!points.length || d.at !== previous.seen) points.push(d.cpu);
    record.points = points.slice(-24);
    record.seen = d.at;
    record.live = true;
    if (typeof d.iface === "string" && d.iface && [d.rx, d.tx].every(n => Number.isSafeInteger(n) && n >= 0)) {
        record.net = [d.rx, d.tx];
        record.iface = d.iface.slice(0, 40);
        if (consistent && previous.iface === record.iface && Array.isArray(previous.net)) {
            const elapsed = d.at - previous.seen;
            if (elapsed > 0) {
                record.rate = record.net.map((v, i) => v >= previous.net[i] ? (v - previous.net[i]) / elapsed : null);
            } else if (Array.isArray(previous.rate)) {
                record.rate = previous.rate;
            }
        }
    }
    return record;
}

function metrics(d, gpu, record, settings) {
    const temp = n => bounded(n, -30, 140) ? Math.round(n) + " °C" : "—";
    const entries = [
        ["cpu", "CPU", percent(d.cpu), COLORS.cpu, d.cores ? d.cores + " 核" : ""],
        ["gpu", "GPU", percent(gpu.load), COLORS.gpu, gpu.name || ""],
        ["memory", "内存", percent(usage(d.memUsed, d.memTotal)), COLORS.memory, size(d.memUsed) + " 已用"],
        ["vram", gpu.shared ? "统一显存" : "显存", size(gpu.used), COLORS.gpu, gpu.shared ? "统一内存" : "共 " + size(gpu.total)],
        ["cputemp", "CPU 温度", temp(d.cpuTemp), COLORS.cpu],
        ["gputemp", "GPU 温度", temp(gpu.temp), COLORS.gpu],
        ["disk", "系统盘", percent(d.diskPct), COLORS.disk, size(d.diskTotal)],
        ["down", "下载", size(record.rate[0], true), COLORS.network, record.iface],
        ["up", "上传", size(record.rate[1], true), COLORS.network, record.iface]
    ];
    return entries.map(([key,label,value,color,detail]) => {
        const mode = settings["view_" + key] || (key === "cpu" || key === "memory" ? "both" : "page");
        return {key,label,value,color,detail,page:mode === "page" || mode === "both",pin:mode === "pin" || mode === "both"};
    });
}

function metricGrid(nodes, entries, record, y) {
    for (let i = 0; i < entries.length; i += 3) {
        const row = entries.slice(i, i + 3);
        const w = (367 - (row.length - 1) * 4) / row.length;
        row.forEach((m, j) => {
            const x = 10 + j * (w + 4);
            nodes.push(box(x, y, w, 36, 6, "$card"),
                caption(m.label, x + 7, y + 12, 9, m.color, w - 14),
                caption(m.value, x + 7, y + 29, 14, "$text", w - 14, true));
            if (m.detail) nodes.push({ ...caption(m.detail, x + w - 6, y + 12, 8, "$muted", w - 55), align:"right" });
            if (m.key === "cpu" && record.points.length > 1) {
                const pts = record.points;
                nodes.push({points:pts.map((v,k)=>[x+w-39+k*32/(pts.length-1), y+30-v*0.12]),stroke:m.color,width:1});
            }
        });
        y += 40;
    }
    return y;
}

function rankPanel(nodes, d, rank, modes, y) {
    const rows = Array.isArray(d.ranks?.[rank]) ? d.ranks[rank].slice(0,4) : [];
    const h = 24 + 18 * Math.max(1,Math.ceil(rows.length/2));
    nodes.push(box(10,y,367,h,6,"$card"),caption("进程排行",18,y+14,10,"$text",90,true));
    modes.forEach((key,i)=>{
        const x=197+i*57, hit={action:key};
        nodes.push({...box(x,y+2,53,16,4,key===rank?"$track":"$card"),hit},
            {...caption(["常驻内存","线程数","CPU"][i],x+6,y+14,9,key===rank?COLORS.cpu:"$muted",45),hit});
    });
    if (!rows.length) nodes.push(caption("此设备未提供排行",18,y+34,10,"$muted",250));
    rows.forEach((row,i)=>{
        const x = 18 + (i%2)*181, baseline=y+32+18*Math.floor(i/2);
        const value = rank==="mem" ? size(row.value) : rank==="threads" ? row.value+" 个线程" : row.value+"%";
        nodes.push(caption(String(i+1),x,baseline,9,"$muted",10),
            caption(row.name,x+11,baseline,10,"$text",96),
            {...caption(value,x+169,baseline,10,COLORS.memory,68,true),align:"right"});
        nodes[nodes.length-2].hover={hint:"PID "+row.pid+" · "+String(row.name).slice(0,22)};
    });
    return y+h+4;
}

function pinnedMetrics(name, entries) {
    if (!entries.length) return null;
    const byKey = new Map(entries.map(metric => [metric.key, metric]));
    const nameWidth = 46;
    const columns = [
        { keys: ["cpu", "gpu"], width: 48, valueWidth: 23 },
        { keys: ["memory", "vram"], width: byKey.has("vram") ? 62 : 48, valueWidth: byKey.has("vram") ? 38 : 23 },
        { keys: ["cputemp", "gputemp"], width: 64, valueWidth: 23 },
        { keys: ["disk"], width: 46, valueWidth: 22 },
        { keys: ["down", "up"], width: 66, valueWidth: 51 }
    ];
    const colors = { cpu: "#63DACF", gpu: "#AB9CF5", memory: "#E9BD75",
        vram: "#AB9CF5", cputemp: "#63DACF", gputemp: "#AB9CF5",
        disk: "#F092AA", down: "#6EB2FA", up: "#ADCFF7" };
    const labels = { vram: "显存", cputemp: "CPU温度", gputemp: "显卡温度", disk: "磁盘", down: "↓", up: "↑" };
    const newPage = () => ({
        width: nameWidth,
        nodes: [
            caption(name, 1, 14.25, 9, "#ECF0F4", nameWidth - 6, true),
            { line: [nameWidth - 2, 4, nameWidth - 2, 19], stroke: "#2C3037", width: 1 }
        ]
    });
    const pages = [];
    let page = newPage();
    for (const column of columns) {
        const items = column.keys.map(key => byKey.get(key)).filter(Boolean);
        if (!items.length) continue;
        if (page.width + column.width > 156) {
            pages.push(page);
            page = newPage();
        }
        const x = page.width;
        items.forEach((metric, row) => {
            const baseline = 8.5 + row * 11.5;
            const rate = metric.key === "down" || metric.key === "up";
            const value = metric.value.replace(" °C", "°C");
            const valueWidth = column.valueWidth;
            page.nodes.push(
                { ...caption(labels[metric.key] || metric.label, x + 2, baseline,
                    rate ? 8.5 : 8, colors[metric.key], column.width - valueWidth - 7), weight: rate ? 700 : 600 },
                { ...caption(value, x + column.width - 4, baseline,
                    rate ? 9.5 : 9, "#ECF0F4", valueWidth, true), align: "right" }
            );
        });
        page.width += column.width;
    }
    pages.push(page);
    const width = Math.max(...pages.map(slide => slide.width));
    // The island measures visible bounds per slide, so reserve the same right edge on each.
    for (const slide of pages) {
        slide.width = width;
        slide.nodes.push(box(width - 5, 0, 1, 1, 0, "#00000000"));
    }
    return { canvas: pages.length === 1 ? pages[0] : pages };
}

function usage(used, total) {
    return total > 0 && bounded(used, 0, total) ? 100 * used / total : null;
}

function ageText(seen, now) {
    if (!seen || seen > now) return "等待首次成功采样";
    const age = now - seen;
    return "上次成功采样 · " + (age < 60 ? "不足 1 分钟前" : Math.floor(age / 60) + " 分钟前");
}

function view(input, clicked) {
    const storage = input.storage || {};
    const source = input.source;
    const settings = input.settings || {};
    if (!source || source.status === "unconfigured")
        return waiting("等待授权", "在「已安装」中授权 " + ENDPOINT, "idle");
    if (source.status !== "ready")
        return waiting("采集器未连接", "请启动服务器连接助手，或按 README 启动 Node.js 采集器。", "offline", storage.selected);
    let devices, assistant, onlineOnly;
    try {
        const data = JSON.parse(source.text);
        assistant = data.assistant === true;
        onlineOnly = assistant ? data.onlineOnly !== false : String(settings.onlineonly) !== "false";
        if (data.version === 1 && data.issue) return waiting("检查采集设置", String(data.issue).slice(0, 90), "idle", storage.selected);
        if (data.version === 1 && Array.isArray(data.devices) && !data.devices.length)
            return waiting("等待启用设备", assistant ? "打开服务器连接助手，添加或启用要监控的设备。" :
                "在插件设置中启用设备并填写 SSH 地址，例如 alice@192.0.2.10。", "idle", storage.selected);
        devices = data.version === 1 && data.devices;
        if (!Array.isArray(devices) || !devices.length || devices.length > 4 ||
            !devices.every(d => d && typeof d.id === "string" && address(d.id)?.id === d.id) ||
            new Set(devices.map(d => d.id)).size !== devices.length) throw Error();
    } catch (_) {
        return waiting("采集数据有误", "请确认授权地址指向服务器监视采集器的 /status。", "offline", storage.selected);
    }
    const now = Math.floor((Number.isFinite(input.now) ? input.now : Date.now()) / 1000);
    const previous = Array.isArray(storage.records) ? storage.records : [];
    devices = devices.map((d, i) => ({ ...d, slot: d.slot || i + 1 }))
        .filter(d => assistant || String(settings["enable" + d.slot]) !== "false");
    if (!devices.length) return waiting("没有启用的设备", "在设置中启用要监控的设备并保存。", "idle");
    const records = devices.map(d => makeRecord(d, previous.find(p => p && p.id === d.id), now));
    if (onlineOnly) {
        devices = devices.filter(d => records.find(r => r.id === d.id).live);
        if (!devices.length) return waiting("暂无在线设备", assistant ? "在服务器连接助手里查看连接状态，或点「测试连接」。" :
            "检查采集器输出，确认 SSH 地址、当前网络和登录凭据。", "offline", storage.selected);
    }
    const names = devices.map((d, i) => labelFor(d, settings, i, assistant));
    const clickedSlot = /^device[1-4]$/.test(clicked || "") ? Number(clicked.slice(-1)) - 1 : -1;
    let index = devices.findIndex(d => d.id === storage.selected);
    const chosen = devices.findIndex(d => d.slot === clickedSlot + 1);
    if (clickedSlot >= 0 && chosen >= 0) index = chosen;
    if (index < 0) index = 0;
    const d = devices[index], record = records.find(r => r.id === d.id), name = names[index];
    const state = record.live ? "running" : d.state === "pending" ? "idle" : "offline";
    const rankModes = ["mem", "threads", "cpu"];
    const rank = rankModes.includes(clicked) ? clicked : rankModes.includes(storage.rank) ? storage.rank : "mem";
    const gpus = Array.isArray(d.gpus) ? d.gpus : [];
    const oldGpu = storage.selected === d.id && Number.isInteger(storage.gpu) ? Math.max(0, storage.gpu) : 0;
    const gpuIndex = gpus.length ? (oldGpu + (clicked === "nextgpu" ? 1 : 0)) % gpus.length : 0;
    const nodes = [caption(name, 14, 20, 15, "$text", 150, true),
        caption(record.live ? d.os + " · SSH" : "SSH", 166, 19, 10, "$muted", 90)];
    if (devices.length>1) {
        const hit={action:"device"+devices[(index+1)%devices.length].slot};
        nodes.push({...box(292,4,81,21,5,"$card"),hit},
            {...caption("设备 "+(index+1)+"/"+devices.length+"  ›",300,18,10,"$text",70),hit});
    }
    if (record.live && gpus.length>1) {
        const hit={action:"nextgpu"};
        nodes.push({...box(232,4,57,21,5,"$card"),hit},
            {...caption("GPU "+(gpuIndex+1)+" ›",237,18,9,COLORS.gpu,51),hit});
    }
    let height = 74;
    let pinned = {text:Array.from(name).slice(0,12).join(""),value:d.state==="pending"?"正在连接":"离线",icon:"chart"};
    if (record.live) {
        const settings=input.settings || {};
        const all=metrics(d,gpus[gpuIndex] || {},record,settings);
        let y=metricGrid(nodes,all.filter(m=>m.page),record,29);
        if (String(settings.showranks)!=="false") y=rankPanel(nodes,d,rank,rankModes,y);
        if (y===29) {
            nodes.push(caption("可在服务器监视设置中选择展开指标",14,47,10,"$muted",358));
            y=52;
        }
        height=Math.max(40,y+4);
        pinned=pinnedMetrics(name,all.filter(m=>m.pin));
    } else {
        const reason = { auth: assistant ? "认证失败，请在连接助手里重新测试。" : "认证失败，请检查 SSH 登录凭据。",
            trust: assistant ? "请在连接助手里测试连接，并核对主机指纹。" : "请在终端连接并核对主机指纹。",
            system: "远端系统或采样命令不受支持。",
            ssh: "SSH 连接失败，请检查主机、网络和 SSH 配置。",
            timeout: "SSH 连接或采样超时。", missing: "Windows 未找到 OpenSSH 客户端。" };
        const detail = d.state === "pending" ? "正在获取第一组读数…" : reason[d.error] || "采样已过期，等待采集器更新。";
        nodes.push(caption(detail, 14, 43, 12, "$text", 367),
            caption(ageText(record.seen, now), 14, 62, 10, "$muted", 367));
    }
    const status = { state, label: name, summary: record.live ? "在线 · CPU " + Math.round(d.cpu) + "%" : (d.state === "pending" ? "正在连接" : "离线") };
    return { status, canvas: { height, nodes },
        ...(pinned ? {pinned} : {}),
        storage: { selected: d.id, records, rank, gpu: gpuIndex } };
}

function refresh(input) { return view(input); }
function action(input) { return view(input, input.action?.id); }


// Runs in macOS's system JavaScript interpreter. Read-only AppleSMC float keys.
// M4 sensor groups are documented in the Stats project's Modules/Sensors/values.swift.
function m4Temperatures() {
    ObjC.import("Foundation");
    ObjC.import("IOKit");
    ObjC.bindFunction("mach_task_self", ["unsigned int", []]);
    ObjC.bindFunction("IOConnectCallStructMethod", ["int",
        ["unsigned int", "unsigned int", "void *", "unsigned long", "void *", "void *"]]);
    const service = $.IOServiceGetMatchingService(0, $.IOServiceMatching("AppleSMC"));
    if (!service) return "";
    const port = Ref();
    const opened = $.IOServiceOpen(service, $.mach_task_self(), 0, port) === 0;
    $.IOObjectRelease(service);
    if (!opened) return "";
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    function data(bytes) {
        let encoded = "";
        for (let i = 0; i < bytes.length; i += 3) {
            const word = bytes[i] << 16 | (bytes[i + 1] || 0) << 8 | (bytes[i + 2] || 0);
            encoded += alphabet[word >> 18] + alphabet[word >> 12 & 63] +
                (i + 1 < bytes.length ? alphabet[word >> 6 & 63] : "=") +
                (i + 2 < bytes.length ? alphabet[word & 63] : "=");
        }
        return $.NSData.alloc.initWithBase64EncodedStringOptions($(encoded), 0);
    }
    function reading(key) {
        // 80-byte SMCKeyData: FourCC at 0, byte count at 28, read command at 42.
        const request = new Uint8Array(80);
        for (let i = 0; i < 4; i++) request[i] = key.charCodeAt(3 - i);
        request[28] = 4;
        request[42] = 5;
        const input = data(request), output = $.NSMutableData.dataWithLength(80);
        const count = data([80,0,0,0,0,0,0,0]).mutableCopy;
        if ($.IOConnectCallStructMethod(port[0], 2, input.bytes, 80, output.mutableBytes, count.mutableBytes)) return null;
        const encoded = ObjC.unwrap(output.base64EncodedStringWithOptions(0));
        const bytes = [];
        let bits = 0, word = 0;
        for (const c of encoded) {
            if (c === "=") break;
            word = word << 6 | alphabet.indexOf(c);
            bits += 6;
            if (bits >= 8) { bits -= 8; bytes.push(word >> bits & 255); }
        }
        if (bytes[40] || bytes.length < 52) return null;
        const t = new DataView(Uint8Array.from(bytes).buffer).getFloat32(48, true);
        // Power-gated M4 sensors may report values close to zero when idle.
        return t >= 5 && t <= 130 ? t : null;
    }
    const lines = [];
    try {
        const groups = {cpuTemp: "Te05 Te0S Te09 Te0H Tp01 Tp05 Tp09 Tp0D Tp0V Tp0Y Tp0b Tp0e",
            gpuTemp: "Tg0G Tg0H Tg1U Tg1k Tg0K Tg0L Tg0d Tg0e Tg0j Tg0k"};
        for (const label of Object.keys(groups)) {
            const values = groups[label].split(" ").map(reading).filter(n => n !== null);
            if (values.length) lines.push(label + "=" + (values.reduce((a,b) => a+b, 0) / values.length).toFixed(1));
        }
    } finally { $.IOServiceClose(port[0]); }
    return lines.join("\n");
}

// Optional Windows-side entry point: node main.js --collect user@linux my-mac
// ssh receives a constant POSIX script on stdin. No host name is interpolated in it.
function startCollector(targets) {
    const fixed = targets.map(address);
    if (fixed.length > 4 || fixed.some(t => !t) || new Set(fixed.map(t => t.id)).size !== fixed.length)
        throw Error("最多填写四个不同的 SSH 地址，或仅用 --collect 跟随岛仔的设置。");
    const http = require("node:http");
    const { execFile } = require("node:child_process");
    const probe = String.raw`export LC_ALL=C
os=$(uname -s) || exit 3
case "$os" in
Linux)
    # The first eight aggregate fields exclude the guest counters already in user/nice.
    cpu_sample() { awk '/^cpu / {s=0; for(i=2;i<=9;i++) s+=$i; printf "%.0f %.0f\n",s,$5+$6; exit}' /proc/stat; }
    first=$(cpu_sample)
    sleep 1
    second=$(cpu_sample)
    awk -v p="$first" -v q="$second" 'BEGIN {
        split(p,a); split(q,b); delta=b[1]-a[1];
        if(delta>0) printf "cpu=%.2f\n",100*(delta-b[2]+a[2])/delta
    }'
    awk '/^cpu[0-9]+ /{n++} END{print "cores=" n+0}' /proc/stat
    awk '$1=="MemTotal:"{m=$2} $1=="MemAvailable:"{a=$2;found=1}
        END{if(m && found) printf "memTotal=%.0f\nmemUsed=%.0f\n",m*1024,(m-a)*1024}' /proc/meminfo
    iface=$(awk '$2=="00000000" && $8=="00000000" && (!found || $7+0<metric){metric=$7+0; nic=$1; found=1} END{print nic}' /proc/net/route 2>/dev/null)
    if [ -n "$iface" ]; then
        awk -v nic="$iface:" '$1==nic {print "iface=" substr(nic,1,length(nic)-1); print "rx=" $2; print "tx=" $10}' /proc/net/dev
    fi
    if command -v nvidia-smi >/dev/null 2>&1; then
        nvidia-smi --query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null |
            awk -F ', *' 'NF==5 {print "nvidia=" $1 "|" $2 "|" $3 "|" $4 "|" $5}'
    fi
    for card in /sys/class/drm/card[0-9]*; do
        [ -r "$card/device/vendor" ] && [ "$(cat "$card/device/vendor")" = 0x1002 ] || continue
        case "$card" in *-*) continue;; esac
        dev="$card/device"
        read_stat() { [ -r "$1" ] && cat "$1"; }
        temp=$(read_stat "$dev"/hwmon/hwmon*/temp1_input)
        printf 'amd=%s|%s|%s|%s|%s\n' "$(basename "$card")" "$(read_stat "$dev/gpu_busy_percent")" "$temp" "$(read_stat "$dev/mem_info_vram_used")" "$(read_stat "$dev/mem_info_vram_total")"
    done
    for sensor in /sys/class/hwmon/hwmon*; do
        [ -r "$sensor/name" ] || continue
        case "$(cat "$sensor/name")" in coretemp|k10temp|cpu_thermal|zenpower)
            for entry in "$sensor"/temp*_input; do
                [ ! -r "$entry" ] || cat "$entry"
            done;;
        esac
    done | awk '/^[0-9]+$/ && $1>0 && $1<=140000 {if($1>max) max=$1} END{if(max) print "cpuTemp=" max/1000}'
    processes=$(ps -eo pid=,rss=,pcpu=,nlwp=,comm= 2>/dev/null)
    volume=/
    ;;
Darwin)
    # Keep the second top sample, which measures a one-second interval.
    # Reuse the CPU interval for the four most threaded tasks.
    top -l 2 -s 1 -n 4 -o threads -stats pid,threads,command | awk '
        /^CPU usage:/ {n=0; for(i=2;i<=NF;i++) if($i=="idle"){s=$(i-1);gsub(/%/,"",s);cpu=100-s;seen=1}}
        $1~/^[0-9]+$/ && $2~/^[0-9]+(\/[0-9]+)?$/ && n<4 {
            pid=$1; count=$2+0; sub(/^[[:space:]]*[0-9]+[[:space:]]+[0-9\/]+[[:space:]]+/,"");sub(/[[:space:]]+$/,"");
            rows[++n]="threads=" pid "|" count "|" $0}
        END{if(seen) printf "cpu=%.2f\n",cpu; for(i=1;i<=n;i++) print rows[i]}'
    chip=$(sysctl -n machdep.cpu.brand_string 2>/dev/null)
    printf 'chip=%s\n' "$chip"
    ioreg -r -c IOAccelerator -d 1 -l -w 0 2>/dev/null | awk '/"PerformanceStatistics" = / {
        gsub(/[{}]/,""); n=split($0,parts,",")
        for(i=1;i<=n;i++){
            if(match(parts[i],/"Device Utilization %"=[0-9]+/)){v=substr(parts[i],RSTART,RLENGTH);sub(/.*=/,"",v);print "gpuLoad=" v}
            if(match(parts[i],/"In use system memory"=[0-9]+/)){v=substr(parts[i],RSTART,RLENGTH);sub(/.*=/,"",v);print "gpuShared=" v}
        } exit}'
    case "$chip" in "Apple M4"*)
        /usr/bin/osascript -l JavaScript 2>/dev/null <<'M4_SENSOR_JS'
(${m4Temperatures.toString()})()
M4_SENSOR_JS
        ;;
    esac
    processes=$(ps -A -o pid=,rss=,pcpu=,ucomm= 2>/dev/null | awk '{
        pid=$1; rss=$2; cpu=$3;sub(/^[[:space:]]*[0-9]+[[:space:]]+[0-9]+[[:space:]]+[0-9.]+[[:space:]]+/,"");
        print pid,rss,cpu,0,$0}')
    printf 'cores=%s\n' "$(sysctl -n hw.logicalcpu)"
    total=$(sysctl -n hw.memsize)
    # Approximate physical memory in use: active, wired and compressed pages.
    vm_stat | awk -v total="$total" '/page size of/ {for(i=1;i<=NF;i++) if($i=="of") page=$(i+1)}
        /^Pages active:/ {a=$NF+0; have=1} /^Pages wired down:/ {w=$NF+0}
        /^Pages occupied by compressor:/ {c=$NF+0}
        END{if(have && page>0 && total>0) printf "memTotal=%.0f\nmemUsed=%.0f\n",total,(a+w+c)*page}'
    iface=$(route -n get default 2>/dev/null | awk '/interface:/{print $2;exit}')
    if [ -n "$iface" ]; then
        netstat -ibn -I "$iface" | awk -v nic="$iface" '$1=="Name" {for(i=1;i<=NF;i++) {
            if($i=="Ibytes") rx=i; if($i=="Obytes") tx=i}}
            $1==nic && $3~/^<Link#/ && rx && tx {print "iface=" nic;print "rx=" $rx;print "tx=" $tx;exit}'
    fi
    volume=/
    [ ! -d /System/Volumes/Data ] || volume=/System/Volumes/Data
    ;;
*) exit 3 ;;
esac
# Sort one snapshot locally. Only four process names and values per ranking cross SSH.
rank_processes() {
    printf '%s\n' "$processes" | sort -k"$2","$2"nr | awk -v kind="$1" -v col="$2" '
        NR<=4 && $1~/^[0-9]+$/ && $col~/^[0-9.]+$/ {pid=$1; value=$col; $1=$2=$3=$4=""; sub(/^[ ]+/,"");sub(/[ ]+$/,"");print kind "=" pid "|" value "|" $0}'
}
rank_processes mem 2
rank_processes cpuRank 3
[ "$os" != Linux ] || rank_processes threads 4
printf 'os=%s\n' "$os"
df -Pk "$volume" | awk 'NR==2 {gsub(/%/,"",$5); printf "diskTotal=%.0f\ndiskPct=%s\n",$2*1024,$5}'
`;
    // The SDK supplies the reader a fixed loopback URL. The companion reads only
    // this plugin's saved record from the local install, never writes settings.
    const fs = require("node:fs"), path = require("node:path");
    const dataDir = process.env.DAOZAI_DATA_DIR || path.join(process.env.APPDATA, "Daozai");
    const recordPath = path.join(dataDir, "local-plugins", "local-zhongzhuojun.service.json");
    let current = new Map();
    let issue, lastRequest = 0, lastCheck = 0;
    function config() {
        if (fixed.length) return { targets: fixed.map((t, i) => ({ ...t, slot: i + 1 })) };
        try {
            const record = JSON.parse(fs.readFileSync(recordPath, "utf8").replace(/^\uFEFF/, ""));
            if (record.package?.manifest?.id !== "zhongzhuojun.service") return { issue: "插件安装记录不匹配。" };
            if (!record.enabled) return { issue: "请在岛仔中启用服务器监视。" };
            if (!record.package.manifest.settings?.some(s => s.key === "host1"))
                return { issue: "请安装新版服务器监视，再填写 SSH 地址。" };
            return savedTargets(record.values || {});
        } catch (_) { return { issue: "请从本地模板安装并启用服务器监视。" }; }
    }
    function update(sample = true) {
        const now = Date.now();
        if (sample && now - lastCheck < 1000) return;
        lastCheck = now;
        const next = config();
        issue = next.issue;
        const entries = new Map();
        for (const target of next.targets || []) {
            const entry = current.get(target.id) || { sample: { id: target.id, state: "pending" }, last: 0 };
            entry.slot = target.slot;
            entry.target = target;
            entries.set(target.id, entry);
            if (sample && !entry.busy && now - entry.last >= 30000) {
                entry.last = now;
                collect(target, entry);
            }
        }
        for (const [id, entry] of current) if (!entries.has(id)) {
            entry.secret = undefined;
            entry.child?.kill();
        }
        current = entries;
    }
    const sshOptions = ["-T", "-o", "StrictHostKeyChecking=yes",
        "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no",
        "-o", "ConnectTimeout=6", "-o", "ConnectionAttempts=1"];
    async function collect(target, entry) {
        if (entry.busy) return;
        entry.busy = true;
        const {host, port, id} = target;
        let channel;
        try {
            const options = [...sshOptions];
            let env;
            if (entry.secret) {
                const { randomUUID } = require("node:crypto");
                const pipe = "\\\\.\\pipe\\daozai-ssh-" + randomUUID();
                const nonce = randomUUID();
                channel = require("node:net").createServer(socket => {
                    socket.on("error", () => {});
                    socket.setTimeout(2500, () => socket.destroy());
                    let request = "";
                    socket.on("data", chunk => {
                        request += chunk;
                        if (!nonce.startsWith(request)) socket.destroy();
                        else if (request === nonce) socket.end(entry.secret || "");
                    });
                });
                await new Promise((ok, fail) => channel.once("error", fail).listen(pipe, ok));
                env = { ...process.env, SSH_ASKPASS: process.execPath, SSH_ASKPASS_REQUIRE: "force",
                    DISPLAY: "daozai", DAOZAI_ASK_PIPE: pipe, DAOZAI_ASK_NONCE: nonce,
                    NODE_OPTIONS: "--require " + JSON.stringify(__filename.replace(/\\/g, "/")) };
                options.push("-o", "BatchMode=no", "-o", "PreferredAuthentications=password",
                    "-o", "NumberOfPasswordPrompts=1");
            } else options.push("-o", "BatchMode=yes");
            await new Promise(resolve => {
                const child = execFile("ssh", [...options, "-p", String(port), host, "sh -s"], {
                    env, timeout: 15000, maxBuffer: 64 * 1024, windowsHide: true, encoding: "utf8"
                }, (err, stdout, stderr) => {
                    resolve();
                    const fields = Object.create(null);
                    const ranks = { mem: [], cpu: [], threads: [] }, gpus = [];
                    for (const line of stdout.split(/\r?\n/)) {
                        const m = /^([a-zA-Z]+)=(.+)$/.exec(line);
                        if (!m) continue;
                        const [, key, value] = m;
                        if (key === "nvidia" || key === "amd") {
                            const [name, load, temp, used, total] = value.split("|");
                            const number = (v, scale) => /^\d+(\.\d+)?$/.test(v) ? Number(v) * scale : null;
                            const unit = key === "amd" ? 1 : 1048576;
                            if (gpus.length < 32) gpus.push({ name: (key === "amd" ? "AMD " : "") + name.slice(0, 50),
                                load: number(load, 1), temp: number(temp, key === "amd" ? 0.001 : 1),
                                used: number(used, unit), total: number(total, unit) });
                        } else if (["mem", "threads", "cpuRank"].includes(key)) {
                            const row = /^(\d+)\|(\d+(?:\.\d+)?)\|(.+)$/.exec(value);
                            const list = ranks[key === "cpuRank" ? "cpu" : key];
                            if (row && list.length < 4) list.push({ pid: Number(row[1]), value: Number(row[2]) * (key === "mem" ? 1024 : 1),
                                name: row[3].replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 50) });
                        } else fields[key] = value;
                    }
                    const cpu = Number(fields.cpu);
                    let error;
                    if (err?.killed) error = "timeout";
                    else if (err?.code === "ENOENT") error = "missing";
                    else if (/host key verification failed|host identification has changed/i.test(stderr)) error = "trust";
                    else if (/permission denied|authentication failed/i.test(stderr)) error = "auth";
                    else if (err?.code === 3) error = "system";
                    else if (err) error = "ssh";
                    else if (!bounded(cpu, 0, 100) || !["Linux", "Darwin"].includes(fields.os)) error = "system";
                    const at = Math.floor(Date.now() / 1000);
                    if (error) {
                        if (error === "auth") entry.secret = undefined;
                        if (entry.sample.error !== error) console.error(id + " · " + error + " · " + stderr.trim().split(/\r?\n/).slice(-1)[0]);
                        entry.sample = { id, state: "offline", error, at };
                        return;
                    }
                    const result = { id, state: "ready", at, cpu, os: fields.os === "Darwin" ? "macOS" : "Linux" };
                    for (const key of ["cores", "memTotal", "memUsed", "diskTotal", "diskPct", "rx", "tx"]) {
                        if (/^\d+$/.test(fields[key]) && Number.isSafeInteger(Number(fields[key]))) result[key] = Number(fields[key]);
                    }
                    if (bounded(Number(fields.cpuTemp), -30, 140)) result.cpuTemp = Number(fields.cpuTemp);
                    if (fields.os === "Darwin" && (fields.gpuLoad !== undefined || fields.gpuTemp !== undefined)) {
                        const apple = /^Apple M/.test(fields.chip || "");
                        gpus.push({ name: apple ? fields.chip.slice(0, 48) : "GPU", shared: apple,
                            load: Number(fields.gpuLoad), temp: Number(fields.gpuTemp),
                            used: apple ? Number(fields.gpuShared) : null });
                    }
                    result.gpus = gpus;
                    result.ranks = ranks;
                    if (fields.iface) result.iface = fields.iface.slice(0, 40);
                    if (entry.sample.state !== "ready") console.log(id + " · " + result.os + " · 已连接");
                    entry.sample = result;
                });
                entry.child = child;
                child.stdin.on("error", () => {}); // SSH may exit before consuming stdin.
                child.stdin.end(probe.replace(/\r\n/g, "\n"));
            });
        } catch (_) {
            entry.sample = { id, state: "offline", error: "ssh" };
        } finally {
            if (channel?.listening) channel.close();
            entry.busy = false;
            entry.child = undefined;
        }
    }
    const origin = "http://127.0.0.1:17863";
    const token = require("node:crypto").randomUUID();
    const errors = { auth: "认证失败，请检查密码或密钥；服务器须允许所选登录方式。",
        trust: "主机指纹未获信任或已变化。请先在终端核对指纹。",
        ssh: "无法连接，请检查地址、端口、网络和远程登录服务。",
        timeout: "连接或采样超时。", missing: "Windows 未找到 SSH 客户端。", system: "远端系统无法提供采样。" };
    function setup(res, message = "") {
        update(false);
        // IDs in current have already passed address(); all other markup is static.
        const forms = Array.from(current, ([id, e]) => `<form method="post" action="/test">
          <strong>第 ${e.slot} 台 · ${id}</strong><p>${e.busy ? "正在测试或采样" : e.sample.state === "ready" ? "已连接" : errors[e.sample.error] || "等待采样"}</p>
          <input type="hidden" name="device" value="${id}"><input type="hidden" name="token" value="${token}">
          <label>SSH 密码（可选） <input type="password" name="password" autocomplete="off" maxlength="512"></label>
          <button>测试连接</button></form>`).join("");
        res.writeHead(200, {"Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store",
            "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"});
        res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
          <title>服务器监视 · 连接测试</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:42rem;margin:3rem auto;padding:0 1rem;color:#203839}form{padding:1rem;margin:1rem 0;background:#edf5f3;border-radius:12px}input,button{font:inherit;max-width:100%}button{margin:.5rem;padding:.25rem .8rem}</style>
          <h1>服务器连接测试</h1><p>在岛仔设置中启用设备并保存地址，例如 <code>alice@192.0.2.10</code>。请换成自己的用户名和设备地址。非默认端口可填 <code>alice@192.0.2.10:2222</code>。</p>
          <p>首次连接先在 PowerShell 运行 <code>ssh alice@192.0.2.10</code>（自定义端口加 <code>-p 2222</code>），核对设备指纹后退出。</p>
          <p>留空使用 SSH 密钥，输入密码可测试密码登录。成功后采集器在本次运行期间使用该密码。禁用设备并保存、重新测试时留空，或关闭采集器即可清除。</p>
          <p role="status"><b>${message}</b></p>${forms || "<p>尚无可测试设备。保存岛仔设置后刷新此页。</p>"}<a href="/">刷新设备列表</a></html>`);
    }
    const server = http.createServer(async (req, res) => {
        if (req.headers.host === "127.0.0.1:17863") {
            if (req.method === "GET" && req.url === "/") return setup(res);
            if (req.method === "POST" && req.url === "/test") {
                if (req.headers.origin !== origin || req.headers["content-type"] !== "application/x-www-form-urlencoded")
                    return res.writeHead(403).end();
                let body = "";
                try { for await (const chunk of req) {
                    body += chunk;
                    if (body.length > 8192) return res.writeHead(413).end();
                } } catch (_) { return res.destroy(); }
                const form = new URLSearchParams(body);
                if (form.get("token") !== token) return res.writeHead(403).end();
                update(false);
                const entry = current.get(form.get("device"));
                if (!entry) return setup(res, "该设备已禁用或地址已更改。");
                if (entry.busy) return setup(res, "设备正在采样，请稍后再测试。");
                const password = form.get("password") || "";
                if (password.length > 512 || /[\r\n\0]/.test(password)) return res.writeHead(400).end();
                entry.secret = password || undefined;
                entry.last = Date.now();
                await collect(entry.target, entry);
                return setup(res, entry.target.id + " · " + (entry.sample.state === "ready" ? "测试成功，已取得性能数据。" : errors[entry.sample.error] || "连接未完成。"));
            }
        }
        if (req.method !== "GET" || req.url !== "/status" || req.headers.host !== "127.0.0.1:17863") {
            res.writeHead(404).end();
            return;
        }
        lastRequest = Date.now();
        update();
        const devices = Array.from(current.values(), e => ({ ...e.sample, slot: e.slot }));
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ version: 1, devices, issue }));
    });
    server.on("error", err => {
        console.error("采集器无法监听 " + ENDPOINT + " · " + err.message);
        process.exitCode = 1;
    });
    server.listen(17863, "127.0.0.1", () => {
        console.log("岛仔授权地址 " + ENDPOINT + "\n连接测试与密码登录：" + origin + "/\n每 30 秒采样，Ctrl+C 停止。");
        if (fixed.length) update();
        setInterval(() => update(Boolean(fixed.length || Date.now() - lastRequest < 90000)), 5000);
    });
}

if (typeof process !== "undefined" && typeof require === "function" && process.env.DAOZAI_ASK_PIPE &&
    process.env.SSH_ASKPASS_REQUIRE === "force" && require.main !== module) {
    // Only answer password prompts. OpenSSH verifies the host key before asking.
    if (!/password:\s*$/i.test(process.argv.slice(1).join(" "))) process.exit(1);
    const fs = require("node:fs");
    const fd = fs.openSync(process.env.DAOZAI_ASK_PIPE, "r+");
    fs.writeSync(fd, process.env.DAOZAI_ASK_NONCE);
    const secret = fs.readFileSync(fd);
    fs.closeSync(fd);
    fs.writeSync(1, Buffer.concat([secret, Buffer.from("\n")]));
    process.exit(0);
}
if (typeof module !== "undefined" && typeof require === "function" && require.main === module) {
    try {
        if (process.argv[2] !== "--collect") throw Error("用法：node main.js --collect");
        startCollector(process.argv.slice(3));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
