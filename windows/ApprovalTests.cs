using System;
using System.Collections;
using System.Reflection;
using System.Windows;
using System.Windows.Controls;
using System.Web.Script.Serialization;
using Forms = System.Windows.Forms;

namespace Pinbase {
    // Exercise the packaged WinForms event and WPF menu without a tray icon, device or worker.
    static class ApprovalTests {
        const BindingFlags Private = BindingFlags.Instance | BindingFlags.NonPublic;
        static object Field(object target,string key) {
            return target.GetType().GetField(key,Private).GetValue(target);
        }
        static void Expect(bool ok,string message) {
            if(!ok) throw new Exception(message);
        }
        [STAThread]
        static void Main(string[] args) {
            var type=Assembly.LoadFrom(args[0]).GetType("Pinbase.ConnectDesktop",true);
            Forms.Form focused=null;
            Action<Forms.Form> focus=form=>focused=form;
            using(var app=(IDisposable)Activator.CreateInstance(type,Private,null,new object[]{focus},null)) {
                var json=new JavaScriptSerializer();
                Action<object> send=m=>type.GetMethod("OnMessage",Private).Invoke(app,new object[]{json.Serialize(m)});
                var tray=(Forms.NotifyIcon)Field(app,"tray");
                Action click=()=>typeof(Forms.NotifyIcon).GetMethod("OnBalloonTipClicked",Private).Invoke(tray,null);
                var menu=(Window)Field(Field(app,"menu"),"window");
                var buttons=((StackPanel)menu.FindName("Approvals")).Children;
                var prompts=(IDictionary)Field(app,"prompts");
                Action<string,long> ask=(key,ms)=>send(new {
                    type="ask", id=key, request=key, title=key, folder=@"C:\Test\"+key, pick=false,
                    expires=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+ms
                });
                var status=(TextBlock)menu.FindName("Status");
                send(new {type="online"});
                Expect(status.Text=="Online" && tray.BalloonTipText=="","silent restored connection");
                send(new {type="offline"});
                Expect(status.Text=="Offline" && tray.BalloonTipText=="","silent interruption");
                send(new {type="online"});
                Expect(status.Text=="Online" && tray.BalloonTipText=="","silent reconnect");
                send(new {type="offline",notice="unavailable"});
                Expect(status.Text=="Offline" && tray.BalloonTipText.Contains("5"),"sustained outage");
                tray.BalloonTipText="";
                send(new {type="online"});
                Expect(status.Text=="Online" && tray.BalloonTipText=="","silent recovery after warning");
                send(new {type="online",notice="paired"});
                Expect(tray.BalloonTipText.Length>0,"new pairing");
                tray.BalloonTipText="";
                send(new {type="online"});
                Expect(tray.BalloonTipText=="","no repeated pairing message");
                ask("expired",-1);
                click();
                Expect(focused==null && buttons.Count==0 && prompts.Count==0,"no expired prompt");
                ask("alpha",60000);
                ask("alpha",60000);
                string approvalText=tray.BalloonTipText;
                send(new {type="offline",notice="unavailable"});
                send(new {type="online",notice="paired"});
                Expect(approvalText.Length>0 && tray.BalloonTipText==approvalText,"approval takes priority");
                click();
                Expect(focused==prompts["alpha"] && focused!=null && buttons.Count==1,"keep approval during connect");
                Expect(!focused.Visible && !tray.Visible && !menu.IsVisible && focused.Tag==null,"no automatic approval");
                ask("beta",60000);
                click();
                Expect(buttons.Count==2 && focused==prompts["beta"],"current notification");
                var first=(Button)buttons[1];
                first.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Expect(focused==prompts["alpha"] && focused.Tag==null && prompts.Count==2,"reopen exact request");
                send(new {type="cancel",request="beta"});
                focused=null;
                click();
                Expect(focused==null && buttons.Count==1,"old notification must not select a different request");
                send(new {type="cancel",request="alpha"});
                first.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Expect(focused==null && buttons.Count==0 && prompts.Count==0,"no reopening after cancellation");
                ask("brief",100);
                Expect(buttons.Count==1,"open until deadline");
                var until=DateTime.UtcNow.AddSeconds(3);
                while(buttons.Count>0 && DateTime.UtcNow<until) {
                    System.Threading.Thread.Sleep(15);
                    Forms.Application.DoEvents();
                }
                click();
                Expect(buttons.Count==0 && prompts.Count==0 && focused==null,"expiry without a heartbeat");
                Console.WriteLine("Connection notices, menu, multiple requests, cancellation and expiry passed.");
            }
        }
    }
}
