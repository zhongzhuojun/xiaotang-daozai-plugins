export LC_ALL=C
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
(function m4Temperatures() {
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
})()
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
