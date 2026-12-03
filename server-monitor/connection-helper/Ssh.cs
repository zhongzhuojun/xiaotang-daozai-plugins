using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Net.Sockets;
using System.Diagnostics;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using System.ComponentModel;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Globalization;

internal static class Vault {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Credential {
        public uint Flags, Type;
        public string TargetName, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME WriteTime;
        public uint BlobSize; public IntPtr Blob;
        public uint Persist, Count; public IntPtr Attributes;
        public string Alias, User;
    }
    [DllImport("advapi32",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CredWrite(ref Credential cred,uint flags);
    [DllImport("advapi32",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CredRead(string target,uint type,uint flags,out IntPtr data);
    [DllImport("advapi32",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CredDelete(string target,uint type,uint flags);
    [DllImport("advapi32")] static extern void CredFree(IntPtr data);
    static string Key(string id){return "Daozai.ServerMonitor/"+id;}
    public static string Read(string id){
        IntPtr ptr;
        if(!CredRead(Key(id),1,0,out ptr)){int err=Marshal.GetLastWin32Error(); if(err==1168)return ""; throw new Win32Exception(err);}
        try {var c=(Credential)Marshal.PtrToStructure(ptr,typeof(Credential));return Marshal.PtrToStringUni(c.Blob,(int)c.BlobSize/2);}
        finally {CredFree(ptr);}
    }
    public static void Store(string id,string value){
        if(String.IsNullOrEmpty(value)){if(!CredDelete(Key(id),1,0)&&Marshal.GetLastWin32Error()!=1168)throw new Win32Exception();return;}
        var c=new Credential{Type=1, TargetName=Key(id),User=id, Persist=2, BlobSize=(uint)(value.Length*2),Blob=Marshal.StringToCoTaskMemUni(value)};
        try {if(!CredWrite(ref c,0))throw new Win32Exception();}finally{Marshal.ZeroFreeCoTaskMemUnicode(c.Blob);}
    }
}

internal sealed class Address {
    public string Host, Id; public int Port;
    public static Address Parse(string input){
        string text=Regex.Replace(input.Trim(),@"^ssh\s+","",RegexOptions.IgnoreCase);
        var m=Regex.Match(text,@"^(?:-p\s+(\d{1,5})\s+)?((?:[A-Za-z0-9_][\w.-]*@)?(?:[A-Za-z0-9_][A-Za-z0-9_.-]*|\[[a-fA-F0-9:]+\]))(?::(\d{1,5}))?$");
        if(!m.Success || text.Length>128 || (m.Groups[1].Success&&m.Groups[3].Success))throw new Exception("地址示例：alice@192.0.2.10 或 alice@192.0.2.10:2222");
        int port=m.Groups[1].Success?int.Parse(m.Groups[1].Value):m.Groups[3].Success?int.Parse(m.Groups[3].Value):22;
        if(port<1||port>65535)throw new Exception("端口须在 1 到 65535 之间。");
        string host=m.Groups[2].Value;return new Address{Host=host,Port=port,Id=host+(port==22?"":":"+port)};
    }
}

internal sealed class Step {public string Name;public bool Ok;public string Detail;}
internal sealed class DiagResult {public readonly List<Step> Steps=new List<Step>();public Dictionary<string,object> Sample;}

internal static class Ssh {
    static readonly UTF8Encoding Utf8=new UTF8Encoding(false);
    internal static string KnownHostsForTest;
    static string askpass;
    static string AskpassPath(){
        if(askpass!=null)return askpass;
        string cur=System.Windows.Forms.Application.ExecutablePath;
        if(cur.All(ch=>ch<128)){askpass=cur;return cur;}
        string dst=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"DaozaiServerMonitor","askpass.exe");
        try{Directory.CreateDirectory(Path.GetDirectoryName(dst));if(!File.Exists(dst)||File.GetLastWriteTimeUtc(cur)>File.GetLastWriteTimeUtc(dst))File.Copy(cur,dst,true);askpass=dst;}
        catch{askpass=cur;}
        return askpass;
    }
    static string Probe(){using(var r=new StreamReader(typeof(Ssh).Assembly.GetManifestResourceStream("probe.sh"),Utf8))return r.ReadToEnd().Replace("\r\n","\n");}
    public static int Answer(string prompt){
        string name=Environment.GetEnvironmentVariable("DZ_MONITOR_PIPE");
        using(var pipe=new NamedPipeClientStream(".",name,PipeDirection.InOut)){
            pipe.Connect(3000);
            var w=new BinaryWriter(pipe,Utf8,true);var r=new BinaryReader(pipe,Utf8,true);
            w.Write(Environment.GetEnvironmentVariable("DZ_MONITOR_NONCE"));w.Write(prompt);w.Flush();
            string reply=r.ReadString();if(reply=="")return 1;
            byte[] bytes=Utf8.GetBytes(reply+"\n");var stdout=Console.OpenStandardOutput();stdout.Write(bytes,0,bytes.Length);stdout.Flush();return 0;
        }
    }
    static Tuple<int,string,string> Exec(Address a,string password,Func<string,bool> trust,string remoteCommand,byte[] stdin,int timeoutMs){
        string name="dz-monitor-"+Guid.NewGuid().ToString("N"),nonce=Guid.NewGuid().ToString("N");
        var security=new PipeSecurity();security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User,PipeAccessRights.FullControl,AccessControlType.Allow));
        using(var pipe=new NamedPipeServerStream(name,PipeDirection.InOut,1,PipeTransmissionMode.Byte,PipeOptions.Asynchronous,4096,4096,security))
        using(var proc=new Process()){
            var io=new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"OpenSSH","ssh.exe")){
                UseShellExecute=false, CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,
                StandardOutputEncoding=Utf8,StandardErrorEncoding=Utf8,
                Arguments="-T -o ConnectTimeout=6 -o ConnectionAttempts=1 -o ClearAllForwardings=yes -o ForwardAgent=no -o ForwardX11=no -o NumberOfPasswordPrompts=1 -o StrictHostKeyChecking="+(trust==null?"yes":"ask")+
                    (KnownHostsForTest==null?"":" -F NUL -o \"UserKnownHostsFile="+KnownHostsForTest+"\"")+
                    (password.Length>0?" -o BatchMode=no -o PreferredAuthentications=password":" -o BatchMode="+(trust==null?"yes":"no")+" -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no")+
                    " -p "+a.Port+" "+a.Host+" \""+remoteCommand+"\""};
            io.EnvironmentVariables["SSH_ASKPASS"]=AskpassPath();
            io.EnvironmentVariables["SSH_ASKPASS_REQUIRE"]="force";io.EnvironmentVariables["DISPLAY"]="daozai";
            io.EnvironmentVariables["DZ_MONITOR_PIPE"]=name;io.EnvironmentVariables["DZ_MONITOR_NONCE"]=nonce;
            var responder=Task.Run(()=>{try{while(true){pipe.WaitForConnection();var r=new BinaryReader(pipe,Utf8,true);var w=new BinaryWriter(pipe,Utf8,true);
                if(r.ReadString()!=nonce){pipe.Disconnect();continue;}
                string prompt=r.ReadString(),answer="";
                if(prompt.IndexOf("fingerprint",StringComparison.OrdinalIgnoreCase)>=0 && prompt.Contains("yes/no") && trust!=null)answer=trust(prompt)?"yes":"no";
                else if(Regex.IsMatch(prompt,@"password:\s*$",RegexOptions.IgnoreCase))answer=password;
                w.Write(answer);w.Flush();pipe.WaitForPipeDrain();pipe.Disconnect();
            }}catch(IOException){}catch(ObjectDisposedException){}catch(InvalidOperationException){}});
            proc.StartInfo=io;proc.Start();
            try {
                var output=proc.StandardOutput.ReadToEndAsync();var err=proc.StandardError.ReadToEndAsync();
                var send=Task.Run(()=>{try{if(stdin!=null&&stdin.Length>0)proc.StandardInput.BaseStream.Write(stdin,0,stdin.Length);}catch(IOException){}finally{proc.StandardInput.Close();}});
                if(!proc.WaitForExit(timeoutMs)){proc.Kill();throw new Exception("连接超时，请检查网络或重试。");}
                return Tuple.Create(proc.ExitCode,output.Result,err.Result);
            }finally{if(!proc.HasExited)proc.Kill();}
        }
    }
    public static Dictionary<string,object> Sample(Address a,string password,Func<string,bool> trust){
        var r=Exec(a,password,trust,"sh -s",Utf8.GetBytes(Probe()),trust==null?18000:120000);
        string error=r.Item3;
        if(r.Item1!=0){
            if(Regex.IsMatch(error,"host key verification|identification has changed",RegexOptions.IgnoreCase))throw new Exception("主机指纹未确认或已变化。请核对设备身份。");
            if(error.IndexOf("Permission denied",StringComparison.OrdinalIgnoreCase)>=0)throw new UnauthorizedAccessException("认证失败，请检查用户名、密码或 SSH 密钥。");
            throw new Exception("连接失败，请检查网络、端口和设备是否开启 SSH。");
        }
        return Parse(r.Item2,a);
    }
    public static DiagResult Diagnose(Address a,string password,Func<string,bool> trust){
        var result=new DiagResult();var sw=Stopwatch.StartNew();
        string tcp=a.Host;int at=tcp.LastIndexOf('@');if(at>=0)tcp=tcp.Substring(at+1);tcp=tcp.Trim('[',']');
        try{
            using(var c=new TcpClient()){var ar=c.BeginConnect(tcp,a.Port,null,null);
                if(!ar.AsyncWaitHandle.WaitOne(5000)){c.Close();result.Steps.Add(new Step{Name="网络端口",Ok=false,Detail="无法连接 "+tcp+":"+a.Port+"，请检查 IP、网络或防火墙。"});return result;}
                c.EndConnect(ar);}
            result.Steps.Add(new Step{Name="网络端口",Ok=true,Detail="可达（"+sw.ElapsedMilliseconds+" ms）"});
        }catch(Exception ex){result.Steps.Add(new Step{Name="网络端口",Ok=false,Detail="无法连接 "+tcp+":"+a.Port+"："+ex.Message});return result;}
        try{
            var login=Exec(a,password,trust,"echo __DZ_AUTH_OK__; uname -s",null,trust==null?18000:120000);
            if(login.Item1!=0){
                string e=login.Item3.Trim();
                if(Regex.IsMatch(e,"host key verification|identification has changed",RegexOptions.IgnoreCase))result.Steps.Add(new Step{Name="SSH 登录",Ok=false,Detail="主机指纹未确认或已变化，请核对设备身份。"});
                else if(e.IndexOf("Permission denied",StringComparison.OrdinalIgnoreCase)>=0)result.Steps.Add(new Step{Name="SSH 登录",Ok=false,Detail="认证失败，请检查用户名、密码或 SSH 密钥。"});
                else result.Steps.Add(new Step{Name="SSH 登录",Ok=false,Detail=e.Length>0?e:"SSH 连接失败。"});
                return result;
            }
            string o=login.Item2,os=o.IndexOf("Darwin",StringComparison.Ordinal)>=0?"macOS":o.IndexOf("Linux",StringComparison.Ordinal)>=0?"Linux":"";
            result.Steps.Add(new Step{Name="SSH 登录",Ok=true,Detail=os==""?"登录成功":"登录成功（"+os+"）"});
        }catch(Exception ex){result.Steps.Add(new Step{Name="SSH 登录",Ok=false,Detail=ex.Message});return result;}
        try{
            result.Sample=Sample(a,password,trust);
            result.Steps.Add(new Step{Name="性能采样",Ok=true,Detail="已读取 "+result.Sample["os"]+" 数据"});
        }catch(Exception ex){result.Steps.Add(new Step{Name="性能采样",Ok=false,Detail=ex.Message});}
        return result;
    }
    static double? Number(string text,double factor){double v;return double.TryParse(text,NumberStyles.Float,CultureInfo.InvariantCulture,out v)&&!double.IsNaN(v)&&!double.IsInfinity(v)?(double?)(v*factor):null;}
    static Dictionary<string,object> Parse(string raw,Address a){
        var fields=new Dictionary<string,string>();var gpus=new List<object>();
        var ranks=new Dictionary<string,List<object>>{{"mem",new List<object>()},{"cpu",new List<object>()},{"threads",new List<object>()}};
        foreach(string line in raw.Split('\n')){
            int sep=line.IndexOf('=');if(sep<1)continue;
            string k=line.Substring(0,sep),v=line.Substring(sep+1).Trim();var parts=v.Split('|');
            if(k=="nvidia"||k=="amd"){if(parts.Length==5&&gpus.Count<32){int scale=k=="amd"?1:1048576;
                gpus.Add(new {name=parts[0],load=Number(parts[1],1),temp=Number(parts[2],k=="amd"?0.001:1),used=Number(parts[3],scale),total=Number(parts[4],scale)});}continue;}
            string rank=k=="cpuRank"?"cpu":k;
            if(k!="cpu"&&ranks.ContainsKey(rank)){var row=v.Split(new[]{'|'},3);int pid;if(row.Length==3&&int.TryParse(row[0],out pid)&&ranks[rank].Count<4)ranks[rank].Add(new {pid=pid,name=row[2],value=Number(row[1],k=="mem"?1024:1)});continue;}
            fields[k]=v;
        }
        Func<string,string> get=k=>fields.ContainsKey(k)?fields[k]:null;
        var cpu=Number(get("cpu"),1);string os=get("os");
        if((os!="Darwin"&&os!="Linux")||cpu==null||cpu<0||cpu>100)throw new Exception("SSH 已连接，但未读到 Linux 或 macOS 性能数据。");
        if(os=="Darwin"&&(get("gpuLoad")!=null||get("gpuTemp")!=null))gpus.Add(new{name=get("chip")??"GPU",shared=(get("chip")??"").StartsWith("Apple M"),load=Number(get("gpuLoad"),1),temp=Number(get("gpuTemp"),1),used=Number(get("gpuShared"),1)});
        var result=new Dictionary<string,object>{{"id",a.Id},{"state","ready"},{"at",DateTimeOffset.UtcNow.ToUnixTimeSeconds()},{"cpu",cpu},{"os",os=="Darwin"?"macOS":os},{"gpus",gpus},{"ranks",ranks},{"iface",get("iface")}};
        foreach(string k in "cores memTotal memUsed diskTotal diskPct rx tx cpuTemp".Split(' '))if(Number(get(k),1)!=null)result[k]=Number(get(k),1);
        return result;
    }
}
