using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Drawing;
using System.Net;
using System.Net.Sockets;
using System.Windows.Forms;
using System.Threading;
using System.Threading.Tasks;
using System.Diagnostics;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using Microsoft.Win32;

public class Device {public string Id{get;set;} public string Name{get;set;} public bool Enabled{get;set;}}
public class Settings {public List<Device> Devices{get;set;} public bool OnlineOnly{get;set;} public Settings(){Devices=new List<Device>();OnlineOnly=true;}}
internal static class App {
    internal static string Folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"DaozaiServerMonitor");
    internal static string FileName{get{return Path.Combine(Folder,"devices.json");}}
    internal static Settings Load(){
        var json=new JavaScriptSerializer();
        if(File.Exists(FileName))return json.Deserialize<Settings>(File.ReadAllText(FileName));
        var s=new Settings();string old=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),"Daozai","local-plugins","local-zhongzhuojun.service.json");
        if(File.Exists(old)){try{var r=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(old));var v=(Dictionary<string,object>)r["values"];
            Func<string,string> field=k=>v.ContainsKey(k)?Convert.ToString(v[k]):"";
            for(int i=1;i<=4;i++){try{var a=Address.Parse(field("host"+i));if(s.Devices.Any(d=>d.Id==a.Id))continue;
                var n=field("name"+i);s.Devices.Add(new Device{Id=a.Id,Name=n=="跟随 SSH 名称"?"":n,Enabled=field("enable"+i)!="false"});}catch(FormatException){}catch(Exception){}}s.OnlineOnly=field("onlineonly")!="false";
        }catch(Exception){}}
        if(s.Devices.Count>0)Save(s);
        return s;
    }
    internal static void Save(Settings s){
        Directory.CreateDirectory(Folder);string tmp=FileName+".new";
        File.WriteAllText(tmp,new JavaScriptSerializer().Serialize(s),new UTF8Encoding(false));
        if(File.Exists(FileName))File.Replace(tmp,FileName,null);else File.Move(tmp,FileName);
    }
    [STAThread] static int Main(string[] args){
        if(!String.IsNullOrEmpty(Environment.GetEnvironmentVariable("DZ_MONITOR_PIPE"))){
            try{return Ssh.Answer(String.Join(" ",args));}catch{return 1;}
        }
        SetProcessDPIAware();Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
        try{
            string fileName=Path.GetFileNameWithoutExtension(Application.ExecutablePath);
            if(fileName.StartsWith("安装") || fileName.StartsWith("DaozaiServerMonitor-Setup",StringComparison.OrdinalIgnoreCase)){
                if(MessageBox.Show("安装到当前 Windows 账户，添加开始菜单入口，并在登录 Windows 时自动重连。继续吗？","安装服务器连接助手",MessageBoxButtons.OKCancel)!=DialogResult.OK)return 0;
                Mutex running;
                if(Mutex.TryOpenExisting(@"Local\DaozaiServerMonitor.v1",out running)){
                    running.Dispose();
                    MessageBox.Show("请先在系统托盘右键「服务器连接助手」，选择「退出助手」，再运行安装程序。","服务器连接助手");
                    return 1;
                }
                Directory.CreateDirectory(Folder);
                string exe=Path.Combine(Folder,"DaozaiServerMonitor.exe");
                File.Copy(Application.ExecutablePath,exe,true);
                var menu=Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));dynamic link=shell.CreateShortcut(Path.Combine(menu,"服务器连接助手.lnk"));link.TargetPath=exe;link.Save();
                using(var key=Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run"))key.SetValue("DaozaiServerMonitor","\""+exe+"\" --tray");
                Process.Start(exe);return 0;
            }
            bool first;using(var m=new Mutex(true,@"Local\DaozaiServerMonitor.v1",out first))
            using(var reveal=new EventWaitHandle(false,EventResetMode.AutoReset,@"Local\DaozaiServerMonitor.Show")){
                if(!first){reveal.Set();return 0;}
                var form=new MonitorWindow(Load(),args.Contains("--tray"));
                var wait=ThreadPool.RegisterWaitForSingleObject(reveal,(o,t)=>{if(form.IsHandleCreated)form.BeginInvoke(new Action(form.Reveal));},null,-1,false);
                Application.Run(form);wait.Unregister(null);
            }
        }catch(Exception ex){MessageBox.Show(ex.Message,"服务器连接助手");return 1;}return 0;
    }
    [System.Runtime.InteropServices.DllImport("user32")]static extern bool SetProcessDPIAware();
}

internal sealed class StatusFeed:IDisposable {
    readonly TcpListener listener=new TcpListener(IPAddress.Loopback,17863);
    public volatile string Snapshot="{\"version\":1,\"devices\":[]}";
    public void Start(){listener.ExclusiveAddressUse=true;listener.Start();Task.Run((Func<Task>)Accept);}
    async Task Accept(){try{while(true){var c=await listener.AcceptTcpClientAsync();Task.Run(()=>Reply(c));}}catch(ObjectDisposedException){}catch(SocketException){}}
    void Reply(TcpClient c){using(c){try{c.ReceiveTimeout=1500;c.SendTimeout=1500;var s=c.GetStream();
        // Cap the header and read only through the first blank line.
        var buf=new StringBuilder();while(buf.Length<4096){int b=s.ReadByte();if(b<0)return;buf.Append((char)b);if(b==10&&buf.ToString().EndsWith("\r\n\r\n"))break;}
        var h=buf.ToString().Split(new[]{"\r\n"},StringSplitOptions.None);
        bool ok=h[0].StartsWith("GET /status HTTP/1.")&&h.Any(l=>String.Equals(l,"Host: 127.0.0.1:17863",StringComparison.OrdinalIgnoreCase));
        byte[] body=Encoding.UTF8.GetBytes(ok?Snapshot:"");byte[] head=Encoding.ASCII.GetBytes("HTTP/1.1 "+(ok?"200 OK":"404 Not Found")+"\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: "+body.Length+"\r\n\r\n");
        s.Write(head,0,head.Length);s.Write(body,0,body.Length);
    }catch(IOException){}catch(SocketException){}}}
    public void Dispose(){listener.Stop();}
}
