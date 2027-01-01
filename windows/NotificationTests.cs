using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using Microsoft.Win32;
using Windows.UI.Notifications;

namespace Pinbase {
    // Replace only the handoff to Windows. No test creates a notifier, shows a toast or changes the real profile.
    sealed class RecordedNotices {
        internal string Title="",Text="";
        internal int Count;
        internal bool Enabled=true;
        internal Action Open;
        internal RecordedNotices(object app) {
            app.GetType().GetField("notify",BindingFlags.Instance|BindingFlags.NonPublic)
                .SetValue(app,(Func<string,string,Action,bool>)((title,text,open)=>{
                    Count++;Title=title;Text=text;Open=open;
                    return Enabled;
                }));
        }
        internal void Click() {if(Open!=null)Open();}
    }

    static class NotificationTests {
        const BindingFlags Any=BindingFlags.Instance|BindingFlags.Static|BindingFlags.NonPublic|BindingFlags.Public;
        const string Own=@"Software\Pinbase\Agent Connector";
        static object Field(object target,string key) {return target.GetType().GetField(key,Any).GetValue(target);}
        static object Get(object target,string key) {return target.GetType().GetProperty(key,Any).GetValue(target,null);}
        static object Call(object target,string key,params object[] args) {
            var type=target as Type;
            return (type ?? target.GetType()).GetMethod(key,Any).Invoke(type==null ? target : null,args);
        }
        static void Expect(bool ok,string message) {if(!ok)throw new Exception("Notifications: "+message);}
        static Window Menu(object app) {return (Window)Field(Field(app,"menu"),"window");}
        static void Press(Button button) {button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));}
        static RadioButton Choice(Window menu,string mode) {
            return ((StackPanel)menu.FindName("NoticeChoices")).Children.Cast<RadioButton>().Single(r=>r.Tag.ToString()==mode);
        }
        internal static void Choose(Window menu,string mode) {
            var radio=Choice(menu,mode);
            Expect(radio.IsEnabled,"choice available");
            radio.IsChecked=true;
            radio.RaiseEvent(new RoutedEventArgs(RadioButton.ClickEvent));
        }

        static void CheckClock(Assembly assembly,RegistryKey user) {
            long now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),start=now;
            Func<long> clock=()=>now;
            var type=assembly.GetType("Pinbase.NotificationPreferences",true);
            Func<object> read=()=>Activator.CreateInstance(type,Any,null,new object[]{user,clock},null);
            var settings=read();
            Expect((bool)Call(settings,"Pause",true) && (long)Get(settings,"PausedUntil")==start+3600000,"exactly one hour");
            now+=3599999;
            settings=read();
            Expect((bool)Get(settings,"Quiet") && !(bool)Call(settings,"Allows",false),"still paused on restart");
            now++;
            Expect(!(bool)Get(settings,"Quiet") && !(bool)Call(settings,"Allows",true),"ends at the deadline in important mode");
            Expect(!(bool)Get(read(),"Quiet"),"a restart cannot extend the pause");
            using(var key=user.CreateSubKey(Own))key.SetValue("Notifications","unknown|bad");
            Expect(Get(read(),"Mode").ToString()=="Important","unknown setting");
            using(var key=user.CreateSubKey(Own))key.SetValue("Notifications","all|9223372036854775807");
            Expect((bool)Call(read(),"Allows",true),"unreasonable deadline ignored");
        }

        static void CheckActivation(Type native,ToastNotification first) {
            var pending=new Queue<Action>();
            var sender=Activator.CreateInstance(native,Any,null,new object[]{(Action<Action>)pending.Enqueue},null);
            var current=native.GetField("current",Any);
            var next=(ToastNotification)native.GetMethod("Build",Any).Invoke(null,new object[]{"App","Next"});
            int clicks=0;
            Action open=()=>clicks++;
            current.SetValue(sender,first);
            Call(sender,"Finish",first,open);
            current.SetValue(sender,next);
            pending.Dequeue()();
            Expect(clicks==0,"a delayed Windows callback cannot open the next request");
            Call(sender,"Finish",next,open);
            pending.Dequeue()();
            Expect(clicks==1 && current.GetValue(sender)==null,"current notification opens once");
            current.SetValue(sender,first);
            Call(sender,"Finish",first,open);
            Call(sender,"Hide");
            pending.Dequeue()();
            Expect(clicks==1,"a hidden notification cannot open a dialog");
        }

        // Without the shortcut of the installer, Windows takes name and icon from the registry.
        static void CheckSender(Assembly assembly,Type native,string appId) {
            string key=@"Software\Classes\AppUserModelId\"+appId;
            string folder=System.IO.Path.Combine(System.IO.Path.GetTempPath(),"Pinbase-Sender-"+Guid.NewGuid().ToString("N"));
            try {
                using(var registry=new TestRegistry()) using(var icon=new System.Drawing.Icon(@"windows\pinbase.ico",32,32)) {
                    var user=registry.Root;
                    for(int i=0;i<2;i++) Call(native,"Register",user,icon,folder);
                    using(var place=user.OpenSubKey(key)) {
                        Expect(place!=null && (string)place.GetValue("DisplayName")=="Pinbase Desktop","name of the sender without a shortcut");
                        string picture=(string)place.GetValue("IconUri");
                        Expect(System.IO.Path.IsPathRooted(picture) && System.IO.Path.GetDirectoryName(picture)==folder,"its icon is next to the other files of the app");
                        using(var image=System.Drawing.Image.FromFile(picture)) Expect(image.Width>=32 && image.RawFormat.Equals(System.Drawing.Imaging.ImageFormat.Png),"icon as PNG");
                    }
                    using(var other=user.CreateSubKey(@"Software\Classes\AppUserModelId\Other")) other.SetValue("DisplayName","Other");
                    Call(AutostartTests.Create(assembly,user),"Clear");
                    using(var place=user.OpenSubKey(key)) using(var other=user.OpenSubKey(@"Software\Classes\AppUserModelId\Other"))
                        Expect(place==null && other!=null,"uninstalling removes only the own sender");
                }
            } finally {if(System.IO.Directory.Exists(folder))System.IO.Directory.Delete(folder,true);}
            // Windows has no setting for a sender that never showed a message. The first one must still go out.
            Func<Func<NotificationSetting>,bool> off=setting=>(bool)Call(native,"Off",setting);
            Expect(!off(()=>{throw System.Runtime.InteropServices.Marshal.GetExceptionForHR(unchecked((int)0x80070490));}),"the first message of a new installation");
            Expect(!off(()=>NotificationSetting.Enabled) && off(()=>NotificationSetting.DisabledForUser) && off(()=>NotificationSetting.DisabledForApplication),"the choice in Windows counts");
            bool failed=false;
            try {off(()=>{throw new InvalidOperationException();});} catch(TargetInvocationException) {failed=true;}
            Expect(failed,"other errors are no permission");
        }

        internal static void Check(Assembly assembly,Func<object,IDisposable> create) {
            var native=assembly.GetType("Pinbase.WindowsNotifications",true);
            string sample="A & B <test> „ä“";
            var toast=(ToastNotification)native.GetMethod("Build",Any).Invoke(null,new object[]{"Claude Code",sample});
            var lines=toast.Content.GetElementsByTagName("text");
            Expect(lines.Length==2 && lines[0].InnerText=="Claude Code" && lines[1].InnerText==sample,"two plain text lines");
            Expect(toast.Tag=="Pinbase" && toast.ExpirationTime>DateTimeOffset.UtcNow && toast.ExpirationTime<=DateTimeOffset.UtcNow.AddMinutes(2),"bounded lifetime");
            CheckActivation(native,toast);
            string appId=(string)native.GetField("AppId",Any).GetRawConstantValue();
            var installer=new System.Xml.XmlDocument();
            installer.Load(@"windows\Connector.wxs");
            var ns=new System.Xml.XmlNamespaceManager(installer.NameTable);
            ns.AddNamespace("w",installer.DocumentElement.NamespaceURI);
            var shortcut=installer.SelectSingleNode("//w:Shortcut[@Directory='ProgramMenuFolder' and @Name='Pinbase Desktop' and @Icon='Connector.ico']",ns);
            var identity=shortcut==null ? null : shortcut.SelectSingleNode("w:ShortcutProperty[@Key='System.AppUserModel.ID']/@Value",ns);
            Expect(identity!=null && identity.Value==appId,"shortcut name, icon and sender identity");
            CheckSender(assembly,native,appId);
            var json=new JavaScriptSerializer();
            using(var registry=new TestRegistry()) {
                var user=registry.Root;
                var start=AutostartTests.Create(assembly,user);
                using(var app=create(start)) {
                    var menu=Menu(app);
                    var notices=new RecordedNotices(app);
                    var row=(Button)menu.FindName("Notifications");
                    var pause=(Button)menu.FindName("PauseNotifications");
                    var main=(StackPanel)menu.FindName("MainMenu");
                    var page=(StackPanel)menu.FindName("NotificationMenu");
                    var buttons=((StackPanel)menu.FindName("Approvals")).Children;
                    var sent=new List<string>();
                    app.GetType().GetField("write",Any).SetValue(app,(Action<string>)(line=>{
                        if((string)json.Deserialize<Dictionary<string,object>>(line)["action"]=="noticed")sent.Add(line);
                    }));
                    Action<object> send=m=>Call(app,"OnMessage",json.Serialize(m));
                    Action<string,string> hook=(tool,moment)=>send(new {type="notice",tool=tool,moment=moment});
                    Expect(Choice(menu,"Important").IsChecked==true && main.Visibility==Visibility.Visible &&
                        page.Visibility==Visibility.Collapsed && AutomationProperties.GetName(row).Contains(AutomationProperties.GetName(Choice(menu,"Important"))),"default in the menu");
                    Press(row);
                    Expect(main.Visibility==Visibility.Collapsed && page.Visibility==Visibility.Visible && !menu.IsVisible,"one page in the tray");
                    Press((Button)menu.FindName("NotificationBack"));
                    Expect(page.Visibility==Visibility.Collapsed && main.Visibility==Visibility.Visible,"back");
                    var source=HwndSource.FromHwnd(new WindowInteropHelper(menu).EnsureHandle());
                    foreach(var key in new[]{Key.Escape,Key.Left,Key.Back}) {
                        Press(row);
                        var back=new KeyEventArgs(Keyboard.PrimaryDevice,source,0,key) {RoutedEvent=Keyboard.PreviewKeyDownEvent};
                        menu.RaiseEvent(back);
                        Expect(back.Handled && main.Visibility==Visibility.Visible && !menu.IsVisible,"keyboard back with "+key);
                    }
                    Press(row);
                    foreach(var tool in new[]{"claude","codex"})hook(tool,"done");
                    Expect(sent.Count==0 && notices.Count==0,"answers are quiet by default, with no receipt");
                    foreach(var tool in new[]{"claude","codex"})hook(tool,"permission");
                    send(new {type="offline",notice="unavailable"});
                    Expect(sent.Count==2 && notices.Count==3,"both tools and a problem");
                    Choose(menu,"All");
                    hook("claude","done");hook("codex","done");
                    Expect(sent.Count==4 && notices.Count==5,"both answers");
                    Press(pause);
                    var prefs=Field(app,"notifications");
                    long until=(long)Get(prefs,"PausedUntil");
                    var time=DateTimeOffset.FromUnixTimeMilliseconds(until).ToLocalTime().ToString("HH:mm",CultureInfo.InvariantCulture);
                    Expect(until>0 && AutomationProperties.GetName(row).Contains(time) && ((TextBlock)menu.FindName("NoticeHint")).Text.Contains(time),"same end on both pages");
                    Expect(!Choice(menu,"Muted").IsEnabled,"mode kept during pause");
                    hook("claude","permission");hook("codex","done");
                    send(new {type="offline",notice="unavailable"});
                    Expect(sent.Count==4 && notices.Count==5,"pause suppresses every category");
                    using(var again=create(start)) {
                        Expect((long)Get(Field(again,"notifications"),"PausedUntil")==until && Choice(Menu(again),"All").IsChecked==true,"same choice and deadline on restart");
                    }
                    Press(pause);
                    Expect(!(bool)Get(prefs,"Quiet") && Choice(menu,"All").IsChecked==true && notices.Count==5,"resume without replay");
                    hook("codex","done");
                    Expect(sent.Count==5 && notices.Count==6,"reply after resuming");
                    Choose(menu,"Muted");
                    Expect(pause.Visibility==Visibility.Collapsed && Choice(menu,"Muted").IsChecked==true,"nothing to pause while muted");
                    send(new {type="online",notice="paired"});
                    Expect(Field(app,"agentsWindow")==null && Field(app,"autostartQuestion")==null,"no automatic greeting or startup question");
                    send(new {type="offline",notice="unavailable"});
                    send(new {type="saveError"});
                    hook("claude","permission");hook("codex","done");
                    Expect(sent.Count==5 && notices.Count==6,"muted notices have no receipt");
                    long expires=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+60000;
                    send(new {type="ask",id="a",request="a",title="demo",folder=@"C:\Test",pick=false,expires=expires});
                    var prompt=((IList)Field(app,"prompts"))[0];
                    Expect(buttons.Count==1 && !(bool)Field(prompt,"Shown") && notices.Count==6,"quiet approval in menu only");
                    send(new {type="mcp",id="setup",title="demo",folder=@"C:\Test",expires=expires,project="demo",
                        targets=new[]{new {tool="codex",state="ready",permissions=new[]{new {server="Demo",host="demo.invalid",read=true,probe="query-docs",name="tools"}}}}});
                    var setup=Field(app,"setup");
                    Expect(((Button)menu.FindName("Mcp")).Visibility==Visibility.Visible && !((Window)Field(setup,"win")).IsVisible &&
                        (bool)Get(Field(setup,"timer"),"IsEnabled"),"MCP setup expires even when waiting in the menu");
                    send(new {type="mcpEnd",id="setup"});
                    Choose(menu,"Important");
                    Call(app,"SyncPrompts");
                    Expect(!(bool)Field(prompt,"Shown") && notices.Count==6,"no late approval popup");
                    Choose(menu,"Muted");
                    Press((Button)buttons[0]);
                    Expect((bool)Field(prompt,"Shown"),"explicit click opens a muted request");
                    send(new {type="cancel",request="a"});
                    Expect(buttons.Count==0,"cancellation removes the row");
                    Call(app,"WaitForReconnect");
                    send(new {type="online"});
                    Expect(!(bool)Get(Field(app,"menu"),"Online"),"late events from a stopped worker are ignored");
                    Expect(((Button)menu.FindName("Reconnect")).Visibility==Visibility.Visible && !menu.IsVisible,"restart waits in the menu");
                    Call(Field(app,"menu"),"Dispose");
                }
                using(var again=create(start)) {
                    var menu=Menu(again);
                    Expect(Choice(menu,"Muted").IsChecked==true,"mute survives restart");
                    Choose(menu,"Important");
                    Call(Field(again,"menu"),"Finish");
                    Expect(!((Button)menu.FindName("Notifications")).IsEnabled,"locked at shutdown");
                }
                CheckClock(assembly,user);
                Call(start,"Clear");
                using(var key=user.OpenSubKey(Own))Expect(key==null || key.GetValue("Notifications")==null,"uninstall cleans up");
            }
            using(var app=create(AutostartTests.Create(assembly,null))) {
                var menu=Menu(app);
                Choose(menu,"All");
                Expect(((TextBlock)menu.FindName("NoticeError")).Visibility==Visibility.Visible && Choice(menu,"Important").IsChecked==true,"failed save rolls the selection back");
            }
            Console.WriteLine("Notification modes, local settings, deadlines, quiet approvals and Windows payload passed.");
        }
    }
}
