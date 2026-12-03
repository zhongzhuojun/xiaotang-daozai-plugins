using System;
using System.IO;
using System.Linq;
using System.Drawing;
using System.Windows.Forms;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Web.Script.Serialization;

internal sealed class MonitorWindow:Form {
    readonly Color ink=Color.FromArgb(33,41,52),muted=Color.FromArgb(94,104,118),accent=Color.FromArgb(96,81,146);
    readonly Settings settings;readonly StatusFeed feed=new StatusFeed();
    readonly Dictionary<string,string> session=new Dictionary<string,string>();
    readonly Dictionary<string,Dictionary<string,object>> samples=new Dictionary<string,Dictionary<string,object>>();
    readonly Dictionary<string,string> reasons=new Dictionary<string,string>();
    readonly HashSet<string> busy=new HashSet<string>(),badLogin=new HashSet<string>();
    readonly Dictionary<string,int> revisions=new Dictionary<string,int>();
    readonly NotifyIcon tray=new NotifyIcon();
    readonly ListBox list=new ListBox();readonly TextBox host=new TextBox(),name=new TextBox(),password=new TextBox();
    readonly CheckBox remember=new CheckBox(),enabled=new CheckBox(),online=new CheckBox();
    readonly Button test=new Button(),add=new Button(),remove=new Button();
    readonly Label result=new Label(),heading=new Label(),passwordLabel=new Label(),savedBadge=new Label();
    readonly System.Windows.Forms.Timer poll=new System.Windows.Forms.Timer();
    Device selected;bool loading,testing,quit,feedUp;string serviceWarning="";
    Font F(float size,bool bold=false){return new Font("Microsoft YaHei UI",size*1.333f,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel);}
    void Put(Control parent,Control child,int x,int y,int w,int h,string text=""){child.Bounds=new Rectangle(x,y,w,h);child.Text=text;parent.Controls.Add(child);}
    Label TextAt(Control p,int x,int y,int w,int h,string s,float size,bool bold=false){var l=new Label{Font=F(size,bold),ForeColor=ink,TextAlign=ContentAlignment.MiddleLeft};Put(p,l,x,y,w,h,s);return l;}
    void Btn(Panel p,Button b,int x,int y,int w,string s,bool primary=false){Put(p,b,x,y,w,35,s);b.FlatStyle=FlatStyle.Flat;b.FlatAppearance.BorderSize=0;b.BackColor=primary?accent:Color.FromArgb(241,240,246);b.ForeColor=primary?Color.White:accent;b.Cursor=Cursors.Hand;}
    public MonitorWindow(Settings initial,bool hidden){
        settings=initial;Text="服务器连接助手";Font=F(10);AutoScaleMode=AutoScaleMode.Dpi;BackColor=Color.FromArgb(245,246,248);
        ClientSize=new Size(940,478);MinimumSize=Size;FormBorderStyle=FormBorderStyle.FixedSingle;MaximizeBox=false;StartPosition=FormStartPosition.CenterScreen;
        TextAt(this,22,13,330,41,"服务器监视",21,true);TextAt(this,24,56,260,28,"设备连接",11,true).ForeColor=accent;
        var left=new Panel{BackColor=Color.White};Put(this,left,22,94,275,357);
        var right=new Panel{BackColor=Color.White};Put(this,right,309,94,609,357);
        TextAt(left,14,15,115,30,"我的设备",13,true);Btn(left,add,152,13,108,"＋ 添加设备");
        Put(left,list,10,62,255,217);list.BorderStyle=BorderStyle.None;list.DrawMode=DrawMode.OwnerDrawFixed;list.ItemHeight=53;
        list.DrawItem+=(o,e)=>{if(e.Index<0)return;var d=(Device)list.Items[e.Index];bool active=e.Index==list.SelectedIndex;
            var bounds=e.Bounds;using(var bg=new SolidBrush(active?Color.FromArgb(240,237,248):Color.White))e.Graphics.FillRectangle(bg,bounds);
            string state=!d.Enabled?"停用":samples.ContainsKey(d.Id)&&Convert.ToString(samples[d.Id]["state"])=="ready"?"在线":busy.Contains(d.Id)?"连接中":reasons.ContainsKey(d.Id)?"离线":"待测试";
            var flags=TextFormatFlags.EndEllipsis|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix;
            TextRenderer.DrawText(e.Graphics,d.Name==""?d.Id:d.Name,Font,new Rectangle(8,bounds.Y+3,170,23),ink,flags);
            TextRenderer.DrawText(e.Graphics,state,Font,new Rectangle(182,bounds.Y+3,67,23),state=="在线"?Color.SeaGreen:muted,flags);
            TextRenderer.DrawText(e.Graphics,d.Id,Font,new Rectangle(8,bounds.Y+25,237,23),muted,flags);
        };
        Put(left,online,15,320,242,29,"岛上仅显示在线设备");online.Checked=settings.OnlineOnly;
        Put(right,heading,19,15,366,35);heading.Font=F(15,true);Put(right,enabled,465,18,132,30,"启用监控");
        TextAt(right,20,70,320,24,"SSH 地址",10,true);TextAt(right,393,70,180,24,"设备昵称",10,true);
        Put(right,host,20,100,351,32);Put(right,name,393,100,195,32);name.MaxLength=22;
        TextAt(right,20,135,565,23,"示例  alice@192.0.2.10   ·   非默认端口可在地址末尾加 :2222",9).ForeColor=muted;
        Put(right,passwordLabel,20,181,335,24,"SSH 密码");passwordLabel.Font=F(10,true);Put(right,savedBadge,130,181,237,23);savedBadge.ForeColor=Color.SeaGreen;
        Put(right,password,20,210,351,32);password.UseSystemPasswordChar=true;password.MaxLength=512;
        Put(right,remember,393,207,205,30,"记住密码");remember.Checked=true;
        Put(right,result,20,258,393,82);result.TextAlign=ContentAlignment.MiddleLeft;result.BackColor=Color.FromArgb(244,246,248);result.Padding=new Padding(8,0,6,0);
        Btn(right,test,433,273,155,"测试连接",true);Btn(left,remove,15,279,96,"移除设备");
        tray.Icon=SystemIcons.Application;tray.Text="服务器连接助手";tray.Visible=true;tray.DoubleClick+=(o,e)=>Reveal();
        var menu=new ContextMenuStrip();menu.Items.Add("设备连接",null,(o,e)=>Reveal());menu.Items.Add("退出助手",null,(o,e)=>{quit=true;Close();});tray.ContextMenuStrip=menu;
        list.SelectedIndexChanged+=(o,e)=>{if(!loading)Edit(list.SelectedItem as Device);};
        add.Click+=(o,e)=>{if(settings.Devices.Count>=4){MessageBox.Show("最多可添加四台设备。");return;}list.ClearSelected();Edit(null);host.Focus();};
        remove.Click+=(o,e)=>{if(selected==null||MessageBox.Show("移除设备并清除助手保存的密码？","移除设备",MessageBoxButtons.YesNo)!=DialogResult.Yes)return;
            var id=selected.Id;Vault.Store(id,"");InvalidateDevice(id);session.Remove(id);settings.Devices.Remove(selected);App.Save(settings);Rebuild(null);Publish();};
        online.CheckedChanged+=(o,e)=>{settings.OnlineOnly=online.Checked;App.Save(settings);Publish();};
        enabled.CheckedChanged+=(o,e)=>{if(loading||selected==null)return;selected.Enabled=enabled.Checked;InvalidateDevice(selected.Id);App.Save(settings);Publish();list.Invalidate();if(selected.Enabled)Tick();};
        test.Click+=async(o,e)=>await Test();host.TextChanged+=(o,e)=>{if(!loading)savedBadge.Text=selected!=null&&host.Text.Trim()==selected.Id&&Vault.Read(selected.Id)!=""?"已保存 · 留空沿用":"";};
        Shown+=(o,e)=>{Rebuild(settings.Devices.FirstOrDefault());OpenFeed();if(hidden&&feedUp)Hide();Tick();poll.Start();};
        poll.Interval=30000;poll.Tick+=(o,e)=>{if(!feedUp)OpenFeed();Tick();};
        FormClosing+=(o,e)=>{if(!quit&&e.CloseReason==CloseReason.UserClosing){e.Cancel=true;Hide();}else{quit=true;poll.Stop();tray.Visible=false;feed.Dispose();}};
    }
    void OpenFeed(){try{feed.Start();feedUp=true;serviceWarning="";}catch(System.Net.Sockets.SocketException){serviceWarning="岛仔接口端口已被占用。请退出旧采集器，助手将自动重试。";result.Text=serviceWarning;}}
    public void Reveal(){Show();WindowState=FormWindowState.Normal;Activate();}
    void Rebuild(Device d){loading=true;list.Items.Clear();foreach(var x in settings.Devices)list.Items.Add(x);list.SelectedItem=d;loading=false;Edit(d);}
    void Edit(Device d){loading=true;selected=d;host.Text=d==null?"":d.Id;name.Text=d==null?"":d.Name;password.Clear();remember.Checked=true;enabled.Checked=d==null||d.Enabled;
        heading.Text=d==null?"添加设备":d.Name==""?d.Id:d.Name;savedBadge.Text=d!=null&&Vault.Read(d.Id)!=""?"已保存 · 留空沿用":"";remove.Enabled=d!=null;
        result.Text=serviceWarning!=""?serviceWarning:d!=null&&reasons.ContainsKey(d.Id)?reasons[d.Id]:"填写地址并测试。使用 SSH 密钥时可留空密码。";loading=false;}
    void InvalidateDevice(string id){revisions[id]=Revision(id)+1;samples.Remove(id);badLogin.Remove(id);reasons.Remove(id);}
    int Revision(string id){return revisions.ContainsKey(id)?revisions[id]:0;}
    string Secret(string id){return session.ContainsKey(id)?session[id]:Vault.Read(id);}
    bool Confirm(string prompt){if(quit||IsDisposed)return false;return (bool)Invoke(new Func<bool>(()=>MessageBox.Show(this,"请与远端设备的主机指纹核对，一致后再继续。\n\n"+prompt,"首次连接 · 核对 SSH 主机指纹",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes));}
    async Task Test(){
        if(testing)return;
        try{
            var a=Address.Parse(host.Text);var old=selected;
            if(settings.Devices.Any(x=>x!=old&&x.Id==a.Id))throw new Exception("已有相同地址的设备，请在左侧选择。");
            if(old==null&&settings.Devices.Count>=4)throw new Exception("最多可添加四台设备。");
            string pw=password.Text;if(pw==""&&old!=null&&old.Id==a.Id)pw=Secret(a.Id);
            string nickname=name.Text.Trim();bool keep=remember.Checked,on=enabled.Checked;
            testing=true;foreach(Control c in new Control[]{list,add,remove,enabled,host,name,password,remember,test})c.Enabled=false;
            test.Text="正在测试…";result.Text="正在测试连接…";InvalidateDevice(a.Id);
            var diag=await Task.Run(()=>Ssh.Diagnose(a,pw,Confirm));
            string summary=string.Join("\n",diag.Steps.Select(s=>(s.Ok?"✓ ":"✗ ")+s.Name+" · "+s.Detail));
            if(diag.Sample==null){result.Text=summary;}
            else{
                Vault.Store(a.Id,keep?pw:"");session.Remove(a.Id);if(!keep&&pw!="")session[a.Id]=pw;
                if(old!=null&&old.Id!=a.Id){Vault.Store(old.Id,"");InvalidateDevice(old.Id);session.Remove(old.Id);}
                var d=old??new Device();d.Id=a.Id;d.Name=nickname;d.Enabled=on;if(old==null)settings.Devices.Add(d);App.Save(settings);
                samples[d.Id]=diag.Sample;reasons[d.Id]="已读取 "+diag.Sample["os"]+" 性能数据。"+(pw!=""&&keep?"密码已保存。":"");
                Rebuild(d);Publish();
                result.Text=summary+(serviceWarning!=""?"\n"+serviceWarning:"");
            }
        }catch(Exception ex){result.Text=ex.Message;}
        finally{testing=false;foreach(Control c in new Control[]{list,add,enabled,host,name,password,remember,test})c.Enabled=true;remove.Enabled=selected!=null;test.Text="测试连接";list.Invalidate();}
    }
    void Tick(){
        foreach(var d in settings.Devices.ToArray())if(d.Enabled&&!testing&&!busy.Contains(d.Id)&&!badLogin.Contains(d.Id))StartSample(d);
    }
    async void StartSample(Device d){
        string id=d.Id;int rev=Revision(id);busy.Add(id);list.Invalidate();
        try{var a=Address.Parse(id);string pw=Secret(id);var value=await Task.Run(()=>Ssh.Sample(a,pw,null));
            if(rev==Revision(id)){samples[id]=value;reasons[id]="已连接 · "+value["os"]+" 性能数据已更新。";}
        }catch(Exception ex){if(rev==Revision(id)){if(ex is UnauthorizedAccessException)badLogin.Add(id);
            samples[id]=new Dictionary<string,object>{{"id",id},{"state","offline"},{"error",ex is UnauthorizedAccessException?"auth":"ssh"}};reasons[id]=ex.Message;}}
        finally{busy.Remove(id);if(!quit){Publish();list.Invalidate();if(selected==d&&!testing&&reasons.ContainsKey(id))result.Text=serviceWarning!=""?serviceWarning:reasons[id];}}
    }
    void Publish(){var data=new List<object>();foreach(var d in settings.Devices.Where(x=>x.Enabled)){
        var s=samples.ContainsKey(d.Id)?new Dictionary<string,object>(samples[d.Id]):new Dictionary<string,object>{{"id",d.Id},{"state","pending"}};
        s["slot"]=settings.Devices.IndexOf(d)+1;s["name"]=d.Name;data.Add(s);}
        feed.Snapshot=new JavaScriptSerializer().Serialize(new{version=1,assistant=true,onlineOnly=settings.OnlineOnly,devices=data});
    }
}
