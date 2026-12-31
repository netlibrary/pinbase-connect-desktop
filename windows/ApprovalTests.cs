using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Web.Script.Serialization;
using Forms = System.Windows.Forms;

namespace Pinbase {
    // Exercise the packaged windows and the menu without a tray icon, device or worker.
    static class ApprovalTests {
        const BindingFlags Private = BindingFlags.Instance | BindingFlags.NonPublic;
        static object Field(object target,string key) {
            return target.GetType().GetField(key,Private).GetValue(target);
        }
        static void Expect(bool ok,string message) {
            if(!ok) throw new Exception(message);
        }
        // Only the key states that this thread sees. The keyboard itself stays as it is.
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        static extern bool SetKeyboardState(byte[] keys);
        [STAThread]
        static void Main(string[] args) {
            if(args.Length>2) { JobTests.Shell(args); return; }
            CheckIcon(@"windows\pinbase.ico");
            var type=Assembly.LoadFrom(args[0]).GetType("Pinbase.ConnectDesktop",true);
            var json=new JavaScriptSerializer();
            Func<object,IDisposable> create=start=>(IDisposable)Activator.CreateInstance(type,Private,null,new object[]{start},null);
            AutostartTests.Check(type.Assembly,create,(target,m)=>type.GetMethod("OnMessage",Private).Invoke(target,new object[]{json.Serialize(m)}));
            AutostartTests.CheckNode(type,args[1]);
            NotificationTests.Check(type.Assembly,create);
            JobTests.Check(args[0],args[1]);
            using(var registry=new TestRegistry())
            using(var app=create(AutostartTests.Create(type.Assembly,registry.Root))) {
                Action<object> send=m=>type.GetMethod("OnMessage",Private).Invoke(app,new object[]{json.Serialize(m)});
                var tray=(Forms.NotifyIcon)Field(app,"tray");
                var notices=new RecordedNotices(app);
                Action click=notices.Click;
                var menu=(Window)Field(Field(app,"menu"),"window");
                var buttons=((StackPanel)menu.FindName("Approvals")).Children;
                var prompts=(IList)Field(app,"prompts");
                Func<string,object> prompt=key=>prompts.Cast<object>().FirstOrDefault(p=>(string)p.GetType().GetField("Request").GetValue(p)==key);
                Func<string,bool> front=key=>prompts.Cast<object>().All(p=>(bool)p.GetType().GetField("Shown").GetValue(p)==(p==prompt(key))) && prompt(key)!=null;
                Action<string,long> ask=(key,ms)=>send(new {
                    type="ask", id=key, request=key, title=key, folder=@"C:\Test\"+key, pick=false,
                    expires=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+ms
                });
                var status=(TextBlock)menu.FindName("Status");
                send(new {type="online"});
                Expect((status.Text=="Verbunden" || status.Text=="Connected") && notices.Text=="","silent restored connection");
                send(new {type="offline"});
                Expect(status.Text=="Offline" && notices.Text=="","silent interruption");
                send(new {type="online"});
                Expect((status.Text=="Verbunden" || status.Text=="Connected") && notices.Text=="","silent reconnect");
                send(new {type="offline",notice="unavailable"});
                Expect(status.Text=="Offline" && notices.Text.Contains("5"),"sustained outage");
                notices.Text="";
                send(new {type="online"});
                Expect((status.Text=="Verbunden" || status.Text=="Connected") && notices.Text=="","silent recovery after warning");
                send(new {type="online",notice="paired"});
                var agentsWindow=Field(app,"agentsWindow");
                Func<bool> greets=()=>(bool)agentsWindow.GetType().GetField("Shown").GetValue(agentsWindow);
                Expect(greets() && !((Window)Field(agentsWindow,"win")).IsVisible && notices.Text=="","a new connection leads to the agents");
                ((Window)Field(agentsWindow,"win")).Close();
                send(new {type="online"});
                Expect(!greets(),"only once");
                ask("expired",-1);
                click();
                Expect(buttons.Count==0 && prompts.Count==0,"no expired prompt");
                ask("alpha",60000);
                ask("alpha",60000);
                string approvalText=notices.Text;
                send(new {type="offline",notice="unavailable"});
                send(new {type="online",notice="paired"});
                Expect(approvalText.Length>0 && notices.Text==approvalText && !greets(),"approval takes priority");
                click();
                Expect(front("alpha") && buttons.Count==1,"keep approval during connect");
                Expect(!((Window)Field(prompt("alpha"),"win")).IsVisible && !tray.Visible && !menu.IsVisible,"no window during the test");
                ask("beta",60000);
                Expect(front("alpha") && buttons.Count==2,"one dialog at a time");
                click();
                Expect(buttons.Count==2 && front("beta"),"current notification");
                var first=(Button)buttons[1];
                first.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Expect(front("alpha") && prompts.Count==2,"reopen exact request");
                send(new {type="cancel",request="beta"});
                click();
                Expect(front("alpha") && buttons.Count==1 && notices.Text!=approvalText,"old notification must not select a different request");
                send(new {type="cancel",request="alpha"});
                first.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Expect(buttons.Count==0 && prompts.Count==0,"no reopening after cancellation");
                Expect(greets(),"the agents come after the approvals");
                ((Window)Field(agentsWindow,"win")).Close();
                ask("brief",100);
                Expect(buttons.Count==1,"open until deadline");
                var until=DateTime.UtcNow.AddSeconds(3);
                while(buttons.Count>0 && DateTime.UtcNow<until) {
                    System.Threading.Thread.Sleep(15);
                    Forms.Application.DoEvents();
                }
                click();
                Expect(buttons.Count==0 && prompts.Count==0,"expiry without a heartbeat");
                Console.WriteLine("Connection notices, menu, multiple requests, cancellation and expiry passed.");

                // Orders for hooks. No window is shown while there is no tray icon.
                var sent=new List<Dictionary<string,object>>();
                type.GetField("write",Private).SetValue(app,(Action<string>)(line=>{
                    var message=json.Deserialize<Dictionary<string,object>>(line);
                    if((string)message["action"]!="agentsCheck") sent.Add(message);
                }));
                var orders=(IList)Field(app,"orders");
                Func<int,string> id=i=>(string)orders[i].GetType().GetField("Id").GetValue(orders[i]);
                Func<int,bool> shown=i=>(bool)orders[i].GetType().GetField("Shown").GetValue(orders[i]);
                Func<int,Window> window=i=>(Window)Field(orders[i],"win");
                Func<int,string> title=i=>((TextBlock)Field(orders[i],"heading")).Text;
                // 0 yes, 1 decline, 2 not me
                Action<int,int> press=(i,n)=>((DockPanel)Field(orders[i],"buttons")).Children.OfType<Button>().ElementAt(n).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Action<int> pump=ms=>{
                    var end=DateTime.UtcNow.AddMilliseconds(ms);
                    do{System.Threading.Thread.Sleep(5);Forms.Application.DoEvents();}while(DateTime.UtcNow<end);
                };
                Action settle=()=>pump(120);
                // New content takes no click for a second.
                Action read=()=>pump(1150);
                Func<int,string> text=i=>String.Join("|",((StackPanel)Field(orders[i],"body")).Children.OfType<TextBlock>().Select(b=>b.Text));
                Func<int,bool> enabled=i=>((DockPanel)Field(orders[i],"buttons")).Children.OfType<Button>().All(b=>b.IsEnabled);
                Func<string,string,string,bool,object> hook=(key,state,hash,stale)=>new {
                    type="hook",id=key,change=false,name="check.mjs",moments=new[]{"activity"},filter="any",state=state,stale=stale,hash=hash,before=(object)null,action="set",recipe="command",
                    targets=new[]{new {tool="claude",file=@"C:\Test\settings.json",before=(string)null,after="node check.mjs",ok=state=="done"?(object)true:null,reason=(string)null,off=false}}
                };
                send(hook("none","done","x",false));
                Expect(orders.Count==0 && buttons.Count==0,"no dialog without a question");
                NotificationTests.Choose(menu,"Muted");
                send(hook("quiet","ask","h0",false));
                Expect(buttons.Count==1 && !shown(0) && sent.Count==0,"muting leaves an unanswered hook in the menu");
                NotificationTests.Choose(menu,"Important");
                send(hook("quiet","ask","h0",false));
                Expect(buttons.Count==1 && !shown(0),"refresh does not replay a muted hook");
                NotificationTests.Choose(menu,"Muted");
                ((Button)buttons[0]).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Expect(shown(0) && sent.Count==0,"open a hook by hand while muted");
                send(new {type="hookEnd",id="quiet"});
                NotificationTests.Choose(menu,"Important");
                Expect(orders.Count==0 && buttons.Count==0,"withdrawn silent hook removed");
                send(hook("one","ask","h1",false));
                send(hook("two","ask","h2",false));
                Expect(orders.Count==2 && buttons.Count==2 && shown(0) && !shown(1),"one dialog at a time, one row for each order");
                Expect(!window(0).IsVisible,"no window during the test");
                window(0).Close();
                settle();
                Expect(sent.Count==0 && buttons.Count==2 && !shown(0) && shown(1),"closing sends nothing and brings up the next one");
                window(1).Close();
                settle();
                Expect(sent.Count==0 && !shown(0) && !shown(1) && buttons.Count==2,"a seen order does not come back on its own");
                ((Button)buttons[1]).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Expect(id(0)=="one" && shown(0),"row opens its order");
                read();
                Expect(enabled(0),"open for an answer");
                send(hook("one","ask","h3",true));
                for(int n=0;n<3;n++) press(0,n);
                settle();
                Expect(sent.Count==0 && !enabled(0) && shown(0) && ((DockPanel)Field(orders[0],"buttons")).Children.Count==3,"a click meant for the content before does not answer");
                read();
                press(0,0);
                Expect(sent.Count==1 && (string)sent[0]["action"]=="hookAllow" && (string)sent[0]["id"]=="one" && (string)sent[0]["hash"]=="h3","yes sends the shown content");
                Expect(((DockPanel)Field(orders[0],"buttons")).Children.Count==1,"no second answer");
                send(hook("one","writing","h3",false));
                Expect(buttons.Count==1,"no row while writing");
                send(hook("one","done","h3",false));
                Expect(shown(0) && orders.Count==2,"result stays until closed");
                window(0).Close();
                settle();
                Expect(orders.Count==1 && id(0)=="two" && sent.Count==1,"result is gone after closing");
                ((Button)buttons[0]).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                press(0,1);
                Expect(sent.Count==1,"a window that just opened takes no click");
                read();
                press(0,1);
                settle();
                Expect(sent.Count==2 && (string)sent[1]["action"]=="hookDeny" && (string)sent[1]["id"]=="two" && !sent[1].ContainsKey("hash") && buttons.Count==0,"decline");
                send(hook("two","ask","h4",false));
                Expect(buttons.Count==0 && !shown(0),"an answered order is not asked again");
                send(new {type="hookEnd",id="two"});
                Expect(orders.Count==0,"end after the answer");
                send(hook("three","ask","h5",false));
                send(hook("four","ask","h6",false));
                send(new {type="hookEnd",id="three"});
                Expect(orders.Count==1 && id(0)=="four" && shown(0),"a withdrawn order makes room for the next");
                string question=title(0);
                read();
                press(0,2);
                Expect((string)sent[2]["action"]=="hookNotMe" && (string)sent[2]["id"]=="four","not me");
                string wait=text(0);
                send(new {type="hookEnd",id="four"});
                Expect(orders.Count==1 && shown(0) && title(0)!=question && text(0)==wait && buttons.Count==0,"waits for the worker");
                send(new {type="refuseError"});
                string unsaved=text(0);
                Expect(unsaved!=wait && shown(0),"says that it is not saved");
                send(new {type="hooks",show=true,accept=true});
                Expect(text(0)==unsaved,"an old state confirms nothing");
                send(new {type="hooks",show=true,accept=false});
                string off=text(0);
                Expect(off!=wait && off!=unsaved && shown(0),"claims it only after the worker confirmed");
                send(new {type="refuseError"});
                Expect(text(0)==off && notices.Text!="","a later error is told in a notification");
                window(0).Close();
                settle();
                Expect(orders.Count==0 && sent.Count==3,"nothing left");

                // A result keeps its window until it is closed. Only then the same order asks again.
                send(hook("five","ask","h7",false));
                send(hook("five","writing","h7",false));
                send(hook("five","failed","h7",false));
                read();
                string result=title(0);
                send(hook("five","ask","h8",false));
                Expect(title(0)==result && buttons.Count==0 && ((DockPanel)Field(orders[0],"buttons")).Children.Count==1,"no question in place of the result");
                press(0,0);
                settle();
                Expect(sent.Count==3 && shown(0) && title(0)!=result && buttons.Count==1,"asks again after closing");
                press(0,0);
                Expect(sent.Count==3,"a double click on the result does not confirm");
                read();
                press(0,0);
                Expect(sent.Count==4 && (string)sent[3]["hash"]=="h8","yes after reading");
                send(hook("five","failed","h8",false));
                send(hook("five","ask","h9",false));
                send(new {type="hookEnd",id="five"});
                Expect(shown(0) && title(0)==result,"a withdrawn order leaves its result");
                window(0).Close();
                settle();
                Expect(orders.Count==0 && sent.Count==4,"and does not ask again");
                sent.RemoveAt(3);

                // Weakening a protection hook asks in the same way.
                foreach(string action in new[]{"off","delete"}){
                    send(new {type="hook",id="guard",action=action,recipe="protect",change=true,name=(string)null,rules=new[]{".env"},moments=new[]{"before"},filter="edit",state="ask",stale=false,hash="g1",
                        before=new {moments=new[]{"before"},filter="edit",rules=new[]{".env"}},always=(object)null,everywhere=new string[0],replaces=false,renews=false,forget=false,
                        targets=new[]{new {tool="claude",file=@"C:\Test\settings.json",before="node x",after=(string)null,ok=(object)null,reason=(string)null,on=true,off=false,forget=false}}});
                    Expect(shown(0) && buttons.Count==1 && title(0).Contains("Claude Code") && title(0).Contains(Environment.MachineName),"asks where it is weakened");
                    read();
                    press(0,0);
                    Expect(sent.Count==4 && (string)sent[3]["action"]=="hookAllow" && (string)sent[3]["hash"]=="g1","yes to "+action);
                    sent.RemoveAt(3);
                    send(new {type="hookEnd",id="guard"});
                    settle();
                    Expect(orders.Count==0,"gone after "+action);
                }

                // An entry that was edited here: its own version or the one from Pinbase. Rows and lists are all in view before the yes.
                foreach(string action in new[]{"restore","keep"}){
                    bool back=action=="restore";
                    Func<string,string,bool,object> version=(state,reason,moved)=>new {type="hook",id="version",action=action,recipe="protect",change=true,name=(string)null,rules=back?new[]{".env","*.key"}:new[]{"*.key","*.pem"},moments=new[]{"before"},filter="edit",state=state,stale=false,hash="v1",
                        before=new {moments=new[]{"before"},filter="edit",rules=back?new[]{"*.key","*.pem"}:new[]{".env","*.key"}},always=(object)null,everywhere=new string[0],replaces=false,renews=false,unread=false,forget=false,dropped=new string[0],
                        targets=new[]{new {tool="codex",file=@"C:\Test\hooks.json",before="node x",after="node y",ok=state=="done"?(object)true:null,reason=reason,on=true,off=false,forget=false,gone=false,entry="{}",
                            rows=new[]{new {at="PreToolUse",name="time",was=60,now=10}},loses=back?new[]{"async"}:new string[0],stays=back?"node other.mjs":null,moved=moved,staysMoved=moved}}};
                    Func<string> all=()=>{
                        var found=new List<string>();
                        Action<object> walk=null;
                        walk=node=>{
                            var line=node as TextBlock;var box=node as TextBox;
                            if(line!=null)found.Add(line.Text);
                            else if(box!=null)found.Add(box.Text);
                            else if(node is DependencyObject)foreach(var child in LogicalTreeHelper.GetChildren((DependencyObject)node))walk(child);
                        };
                        walk(Field(orders[0],"body"));
                        return "|"+String.Join("|",found)+"|";
                    };
                    Func<string,string,bool> says=(de,en)=>all().Contains("|"+de+"|") || all().Contains("|"+en+"|");
                    send(version("ask",null,back));
                    Expect(shown(0) && (title(0)==(back?"Pinbase-Stand wiederherstellen?":"Stand von "+Environment.MachineName+" übernehmen?") || title(0)==(back?"Restore the Pinbase version?":"Keep the version on "+Environment.MachineName+"?")),"asks which version counts");
                    Expect(says("60 Sekunden","60 seconds") && says("10 Sekunden","10 seconds") && says("Zeitlimit","Time limit"),"names both time limits");
                    string listed=all();
                    int gone=Math.Max(listed.IndexOf("|Nicht mehr geschützt|"),listed.IndexOf("|No longer protected|")),now=Math.Max(listed.IndexOf("|Geschützt|"),listed.IndexOf("|Protected|"));
                    Expect(gone>=0 && now>gone && listed.IndexOf(back?"*.pem":".env",gone)<now,"the rule that is lost stands above the list");
                    Expect(says("Fällt weg","No longer there")==back && says("Bleibt als eigener Eintrag:","Stays as an entry of its own:")==back,"names what goes and what stays");
                    Expect(says("Der Eintrag bekommt in Codex einen neuen Platz. Er startet dort erst, wenn du ihn wieder erlaubst.","The entry gets a new place in Codex. It only starts there once you allow it again.")==back,"a new place needs a new permission");
                    read();
                    press(0,0);
                    Expect(sent.Count==4 && (string)sent[3]["action"]=="hookAllow" && (string)sent[3]["hash"]=="v1","yes to "+action);
                    sent.RemoveAt(3);
                    send(version("done",null,back));
                    Expect(says("Wiederhergestellt","Restored")==back && says("Übernommen","Kept")!=back,"the result of "+action);
                    // At its old place Codex may ask as well. Only for restoring: keeping writes nothing.
                    Func<bool> conditional=()=>all().Contains("Eine frühere Erlaubnis für genau diesen Hook gilt weiter.") || all().Contains("An earlier permission for exactly this hook still applies.");
                    Expect(!conditional(),"a new place says enough about the permission");
                    window(0).Close();
                    settle();
                    send(version("ask",null,false));
                    Expect(conditional()==back,"the permission is named before the yes to "+action);
                    send(version("done",null,false));
                    Expect(conditional()==back && all().Contains("/hooks")==back,"and with the result of "+action);
                    window(0).Close();
                    settle();
                    send(version("failed","edited",back));
                    send(new {type="hookEnd",id="version"});
                    settle();
                    Expect(orders.Count==0,"gone after "+action);
                }

                // Kept hooks need no connection: the menu leads to their window, and each click there asks once more.
                var keep=(Button)menu.FindName("Hooks");
                send(new {type="hooksKept",items=new object[0]});
                Expect(keep.Visibility==Visibility.Visible,"always there with a connection");
                type.GetField("hooks",Private).SetValue(app,null);
                send(new {type="hooksKept",items=new object[0]});
                Expect(keep.Visibility!=Visibility.Visible,"nothing to show without a connection");
                send(new {type="hooksKept",items=new object[]{
                    new {id="k1",name="check.mjs",tool="claude",off=true,until=(string)null,readable=true},
                    new {id="k2",name=(string)null,tool="codex",off=false,until="2026-10-28T10:00:00.000Z",readable=false}}});
                Expect(keep.Visibility==Visibility.Visible,"kept hooks have their own way in");
                Func<List<Button>> choices=()=>((StackPanel)Field(Field(app,"hooks"),"kept")).Children.OfType<StackPanel>().SelectMany(row=>((WrapPanel)row.Children[2]).Children.OfType<Button>()).ToList();
                Expect(choices().Count==3,"an entry that does not open can only be deleted");
                Func<string,string,string,string,string,object> own=(key,action,state,hash,reason)=>new {
                    type="hook",id=key,action=action,local=true,foreign=true,recipe=(string)null,change=false,name="check.mjs",rules=(object)null,moments=new string[0],filter="any",state=state,stale=false,hash=hash,before=(object)null,
                    targets=new[]{new {tool="codex",file=@"C:\Test\hooks.json",before=(string)null,after=(string)null,ok=state=="done"?(object)true:null,reason=reason,on=false,off=false,forget=false,entry="{}",moved=true}}};
                choices()[0].RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Expect(sent.Count==4 && (string)sent[3]["action"]=="keptBack" && (string)sent[3]["id"]=="k1","bring back");
                // An order that is open already makes room for the answer to the click.
                send(hook("open","ask","x1",false));
                send(own("back","undo","ask","x2",null));
                Expect(shown(1) && !shown(0),"the question of the click comes first");
                Expect(((DockPanel)Field(orders[1],"buttons")).Children.Count==2,"nobody else can have asked for it");
                read();
                press(1,0);
                Expect(sent.Count==5 && (string)sent[4]["action"]=="hookAllow" && (string)sent[4]["id"]=="back" && (string)sent[4]["hash"]=="x2","yes to bringing back");
                send(own("back","undo","done","x2",null));
                Expect(shown(1) && text(1).Contains("/hooks"),"says that Codex asks again");
                window(1).Close();
                settle();
                Expect(orders.Count==1 && !shown(0) && buttons.Count==1,"the order keeps its row");
                choices()[2].RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Expect(sent.Count==6 && (string)sent[5]["action"]=="keptDrop" && (string)sent[5]["id"]=="k2","delete for good");
                send(own("drop","drop","ask","x3",null));
                Expect(shown(1),"in front of the order as well");
                window(1).Close();
                settle();
                Expect(sent.Count==7 && (string)sent[6]["action"]=="hookDeny" && (string)sent[6]["id"]=="drop" && buttons.Count==1,"closing takes the click back");
                send(new {type="hookEnd",id="drop"});
                settle();
                Expect(orders.Count==1,"and nothing of it stays");
                send(own("no","undo","failed","x4","exists"));
                Expect(orders.Count==2 && shown(1),"says at once why it does not work");
                window(1).Close();
                settle();
                send(new {type="hookEnd",id="open"});
                settle();
                Expect(orders.Count==0 && buttons.Count==0,"no question left");
                send(new {type="hooksKept",items=new object[0]});
                Expect(keep.Visibility!=Visibility.Visible,"nothing kept, nothing to open");
                sent.RemoveRange(3,sent.Count-3);
                send(new {type="hooks",show=true,accept=false});

                // Before the switch is turned on, its window names everything that is sent.
                var told=String.Join(" ",((StackPanel)((ScrollViewer)((DockPanel)((Window)Field(Field(app,"hooks"),"win")).Content).Children[1]).Content).Children.OfType<TextBlock>().Select(b=>b.Text));
                Expect(told.Contains("wann Hooks aus Pinbase gelaufen sind und mit welchem Ergebnis") || told.Contains("when hooks from Pinbase ran and with which result"),"the note names runs and results");
                Expect(told.Contains("sieht Pinbase auch das neue Zeitlimit und die neue Liste") || told.Contains("Pinbase also sees the new time limit and the new list"),"the note names what an edit here sends");

                // Folder approvals take priority. The worker hears only of messages handed to Windows.
                NotificationTests.Choose(menu,"All");
                notices.Count=0;
                ask("gamma",60000);
                approvalText=notices.Text;
                send(new {type="notice",tool="codex",moment="done"});
                Expect(notices.Text==approvalText && notices.Count==1 && sent.Count==3,"approval keeps its notification");
                click();
                Expect(front("gamma"),"approval still opens from its notification");
                send(new {type="cancel",request="gamma"});
                send(new {type="notice",tool="codex",moment="done"});
                string finished=notices.Text;
                Expect(notices.Title=="Codex" && finished!=approvalText,"notice names the app");
                Expect(sent.Count==4 && (string)sent[3]["action"]=="noticed" && (string)sent[3]["tool"]=="codex" && (string)sent[3]["moment"]=="done","a shown notice is told");
                sent.RemoveAt(3);
                notices.Enabled=false;
                send(new {type="notice",tool="claude",moment="permission"});
                Expect(notices.Title=="Claude Code" && notices.Text!=finished,"notice tells what happened");
                Expect(sent.Count==3,"blocked by Windows, nothing shown");
                click();
                Expect(prompts.Count==0,"a notice opens nothing");
                notices.Enabled=true;
                ask("delta",60000);
                Expect(notices.Title=="Pinbase Desktop","own title for approvals");
                send(new {type="cancel",request="delta"});

                send(new {type="hooks",show=true,accept=false});
                var settings=Field(app,"hooks");
                var accept=(System.Windows.Controls.Primitives.ToggleButton)Field(settings,"accept");
                Expect(accept.IsChecked==false,"accepting starts off");
                accept.IsChecked=true;
                var body=(DockPanel)((Window)Field(settings,"win")).Content;
                ((StackPanel)((Border)body.Children[0]).Child).Children.OfType<Button>().Last().RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Expect(sent.Count==4 && (string)sent[3]["action"]=="hooksSave" && (bool)sent[3]["show"] && (bool)sent[3]["accept"],"both switches are saved");
                send(new {type="hooks",show=true,accept=true});
                Expect(accept.IsChecked==true,"accepting is on");
                send(new {type="refuseError"});
                Expect(accept.IsChecked==false,"off after \"not me\", even if that is not saved yet");
                // The same while the window stands open, which is what these two calls ask for without showing it.
                foreach(string change in new[]{"refuseError","hooks"}){
                    send(new {type="hooks",show=true,accept=true});
                    var open=(Window)Field(settings,"win");
                    open.WindowStartupLocation=WindowStartupLocation.Manual;open.Left=open.Top=-20000;open.ShowActivated=false;open.ShowInTaskbar=false;
                    open.Show();
                    accept.IsChecked=true;
                    send(change=="hooks"?(object)new {type="hooks",show=true,accept=false}:new {type="refuseError"});
                    Expect(accept.IsChecked==false,"an open window follows as well");
                    open.Hide();
                }
                Console.WriteLine("Hook orders, notices and switches passed.");

                // A yes needs the whole question in view. The windows stand far outside the screen and take no focus.
                int before=sent.Count;
                string tail=String.Join(" ",Enumerable.Repeat("--option=value",400));
                Func<string,string,string,string,bool,object> full=(key,hash,claude,codex,change)=>new {
                    type="hook",id=key,change=change,name="check.mjs",moments=new[]{"done"},filter="any",state="ask",stale=false,hash=hash,action="set",recipe="command",
                    before=change?(object)new {moments=new[]{"done"},filter="any"}:null,
                    targets=new[]{"claude","codex"}.Select(t=>new {tool=t,file=@"C:\Test\"+t+".json",before=change?(t=="claude"?claude:codex)+" --old":null,
                        after=t=="claude"?claude:codex,ok=(object)null,reason=(string)null,off=false}).ToArray()
                };
                Action place=()=>{
                    var w=window(0);
                    w.WindowStartupLocation=WindowStartupLocation.Manual;w.Left=w.Top=-20000;w.ShowActivated=false;w.ShowInTaskbar=false;
                    w.Show();
                    read();
                };
                Func<ScrollViewer> view=()=>(ScrollViewer)Field(orders[0],"scroll");
                Func<int,Button> button=n=>((DockPanel)Field(orders[0],"buttons")).Children.OfType<Button>().ElementAt(n);
                Func<List<TextBox>> commands=()=>((StackPanel)Field(orders[0],"body")).Children.OfType<Border>().Select(b=>b.Child).OfType<TextBox>().ToList();
                Action<bool,string> answer=(yes,message)=>{
                    var hint=(TextBlock)Field(orders[0],"hint");
                    Expect(button(0).IsEnabled==yes && button(1).IsEnabled && button(2).IsEnabled,message+": buttons");
                    Expect(hint.IsVisible==!yes && hint.Text!="" && AutomationProperties.GetHelpText((TextBlock)Field(orders[0],"heading"))==(yes?"":hint.Text),message+": hint");
                };
                Action<UIElement,Key> hit=(on,key)=>{
                    // Shift, Ctrl or Alt held for another program must not count here.
                    SetKeyboardState(new byte[256]);
                    on.RaiseEvent(new KeyEventArgs(Keyboard.PrimaryDevice,PresentationSource.FromVisual(on),0,key){RoutedEvent=Keyboard.PreviewKeyDownEvent});
                    settle();
                };

                send(full("six","h10","node.exe "+tail+" --claude","C:\\x\\node.exe "+tail+" --codex",false));
                place();
                Expect(commands().Count==2 && commands()[0].Text.EndsWith("--claude") && commands()[1].Text.EndsWith("--codex"),"one full line for each app");
                Expect(commands().All(b=>b.ActualHeight>150 && b.ExtentHeight<=b.ViewportHeight+1),"no line is cut inside its box");
                Expect(window(0).ActualHeight<=SystemParameters.WorkArea.Height && view().ScrollableHeight>1,"the window fits the screen, its body scrolls");
                answer(false,"long command");
                press(0,0);
                Expect(sent.Count==before,"no yes before the end was in view");
                hit(commands()[0],Key.PageDown);
                Expect(view().VerticalOffset>0,"the keyboard scrolls from inside a command");
                hit(button(1),Key.Home);
                Expect(view().VerticalOffset==0,"and from a button");
                answer(false,"back at the top");
                hit(button(1),Key.End);
                answer(true,"scrolled to the end");
                hit(button(1),Key.Home);
                answer(true,"once is enough");
                hit(button(1),Key.End);
                send(full("six","h11","node.exe "+tail+" --claude2","node.exe "+tail+" --codex",false));
                read();
                Expect(view().VerticalOffset==0,"new content starts at its top");
                answer(false,"new content");
                hit(button(1),Key.End);
                press(0,0);
                Expect(sent.Count==before+1 && (string)sent[before]["hash"]=="h11","yes after the end was in view");
                send(new {type="hookEnd",id="six"});

                send(full("seven","h12","node.exe check.mjs","node.exe check.mjs",false));
                place();
                Expect(view().ScrollableHeight<1,"a short command fits");
                answer(true,"short command");
                double height=window(0).ActualHeight;
                window(0).SizeToContent=SizeToContent.Manual;window(0).Height=320;
                settle();
                answer(false,"smaller than its content");
                window(0).Height=height;
                settle();
                answer(true,"large enough again");
                window(0).Height=320;
                settle();
                hit(button(1),Key.End);
                answer(true,"small and scrolled");
                window(0).Height=280;
                settle();
                answer(true,"already read");
                send(new {type="hookEnd",id="seven"});

                send(full("eight","h13","node.exe "+tail+" "+tail,"node.exe "+tail+" --codex",true));
                place();
                answer(false,"long change");
                press(0,0);
                Expect(sent.Count==before+1,"no yes to a change before the end was in view");
                hit(button(1),Key.End);
                answer(true,"change read");
                press(0,0);
                Expect(sent.Count==before+2 && (string)sent[before+1]["hash"]=="h13","yes to a change");
                send(new {type="hookEnd",id="eight"});

                // Letters that Windows draws as nothing are shown with their number, in both views. Others stay as they are.
                foreach(bool change in new[]{false,true}){
                    send(full("nine","h14","node.exe C:\\w\\che\u1700ck.mjs \U00011083","node.exe C:\\w\\pr\u00FCfen\u6587\u4EF6e\u0301.mjs \U0001F600",change));
                    place();
                    var lines=change?((StackPanel)Field(orders[0],"body")).Children.OfType<Border>().Select(b=>b.Child).OfType<Grid>().SelectMany(g=>g.Children.OfType<TextBlock>()).Select(b=>b.Text).ToList():
                        commands().Select(b=>b.Text).ToList();
                    Expect(lines.Contains("node.exe C:\\w\\che‹U+1700›ck.mjs ‹U+11083›"),"letters without a picture are named");
                    Expect(lines.Contains("node.exe C:\\w\\pr\u00FCfen\u6587\u4EF6e\u0301.mjs \U0001F600"),"umlauts, accents, Chinese and emoji stay");
                    send(new {type="hookEnd",id="nine"});
                }

                // A list has to be read to its end. The technical part behind it does not count, open or closed.
                Func<string,string,object> list=(key,action)=>new {type="hook",id=key,action=action,recipe="protect",change=action!="set",name=(string)null,
                    rules=Enumerable.Range(1,120).Select(i=>"folder "+i+"/*.json").ToArray(),moments=new[]{"before"},filter="edit",state="ask",stale=false,hash="h16",
                    before=action=="set"?null:(object)new {moments=new[]{"before"},filter="edit",rules=Enumerable.Range(1,120).Select(i=>"folder "+i+"/*.json").ToArray()},
                    always=new[]{"x"},everywhere=new string[0],replaces=false,renews=false,forget=false,
                    targets=new[]{new {tool="claude",file=@"C:\Test\settings.json",before=action=="set"?null:"node x "+tail,after="node x "+tail,ok=(object)null,reason=(string)null,on=action!="set",off=false,forget=false}}};
                foreach(string action in new[]{"set","off"}){
                    send(list("list",action));
                    place();
                    var details=(Expander)Field(orders[0],"details");
                    Expect(!details.IsExpanded,"technical part starts closed");
                    answer(false,"long list");
                    details.IsExpanded=true;
                    settle();
                    answer(false,"opening the technical part reads nothing");
                    double end=details.TranslatePoint(new Point(),(UIElement)Field(orders[0],"body")).Y+20;
                    view().ScrollToVerticalOffset(end-view().ViewportHeight-30);
                    settle();
                    answer(false,"not quite at the end of the list");
                    view().ScrollToVerticalOffset(end-view().ViewportHeight+1);
                    settle();
                    Expect(view().VerticalOffset<view().ScrollableHeight-100,"the technical part goes on below");
                    answer(true,"list read");
                    send(new {type="hookEnd",id="list"});
                }

                // An old check that is replaced: the rules that go stand above the new list, or the dialog says that it can't tell.
                foreach(string recipe in new[]{"protect","block"})foreach(bool change in new[]{false,true})foreach(bool unread in new[]{false,true}){
                    send(new {type="hook",id="again",action="set",recipe=recipe,change=change,name=(string)null,rules=new[]{"kept"},moments=new[]{"before"},filter="edit",state="ask",stale=false,hash="h17",
                        before=change?(object)new {moments=new[]{"before"},filter="edit",rules=new[]{"kept","was/","OLD/"}}:null,always=(object)null,everywhere=new string[0],replaces=true,renews=false,forget=false,
                        dropped=new[]{"old/","older/"},unread=unread,
                        targets=new[]{new {tool="claude",file=@"C:\Test\settings.json",before=change?"node y":null,after="node x",ok=(object)null,reason=(string)null,on=change,off=false,forget=false}}});
                    var parts=((StackPanel)Field(orders[0],"body")).Children.OfType<Border>().ToList();
                    var lists=parts.Select(b=>b.Child).OfType<Grid>().Select(g=>String.Join(" ",g.Children.OfType<TextBlock>().Select(b=>b.Text).Where(x=>x!=""))).ToList();
                    Expect(lists.Count==2 && lists[0]==(change?"- was/ - OLD/ - older/":"- old/ - older/") && lists[1].EndsWith("kept"),"names what the old check covered: "+String.Join(" | ",lists));
                    var head=text(0);
                    Expect(recipe=="protect"?head.Contains("Nicht mehr geschützt") || head.Contains("No longer protected"):head.Contains("Nicht mehr gestoppt") || head.Contains("No longer stopped"),"says that it goes");
                    var warned=parts.Select(b=>b.Child).OfType<DockPanel>().SelectMany(p=>p.Children.OfType<TextBlock>()).Select(b=>b.Text).ToList();
                    Expect(warned.Any(x=>x.Contains("Die alte Liste kann Pinbase nicht lesen.") || x.Contains("read the old list."))==unread,"says if the old list cannot be read");
                    send(new {type="hookEnd",id="again"});
                    settle();
                }

                // The ready-made hook runs a line from Pinbase Desktop itself, so it can be answered at once.
                send(new {type="hook",id="ten",change=false,name=(string)null,action="set",recipe="notify",moments=new[]{"permission","done"},filter="any",state="ask",stale=false,hash="h15",before=(object)null,
                    targets=new[]{new {tool="claude",file="C:\\Test\\claude.json",before=(string)null,after="node.exe "+tail,ok=(object)null,reason=(string)null,off=false}}});
                place();
                Expect(view().ScrollableHeight>1,"it does not fit either");
                answer(true,"ready-made hook");
                send(new {type="hookEnd",id="ten"});
                Expect(orders.Count==0,"no window left");
                Console.WriteLine("Long commands, scrolling and resizing passed.");
            }
            using(var registry=new TestRegistry()) {
                var start=AutostartTests.Create(type.Assembly,registry.Root);
                using(var app=create(start)) FolderTests.Check(app,start);
            }
        }
        // The free-standing P fills most of the height in every size of the icon.
        static void CheckIcon(string file) {
            using(var stream=System.IO.File.OpenRead(file)) {
                var frames=new System.Windows.Media.Imaging.IconBitmapDecoder(stream,System.Windows.Media.Imaging.BitmapCreateOptions.None,System.Windows.Media.Imaging.BitmapCacheOption.OnLoad).Frames;
                Expect(frames.Count==10,"ten sizes");
                foreach(var frame in frames) {
                    int width=frame.PixelWidth,height=frame.PixelHeight,clear=0,top=height,bottom=-1;
                    var pixels=new byte[width*height*4];
                    new System.Windows.Media.Imaging.FormatConvertedBitmap(frame,System.Windows.Media.PixelFormats.Bgra32,null,0).CopyPixels(pixels,width*4,0);
                    for(int i=0;i<width*height;i++) {
                        int alpha=pixels[i*4+3];
                        if(alpha==0) clear++;
                        if(alpha<128) continue;
                        top=Math.Min(top,i/width);bottom=i/width;
                    }
                    Expect(clear>width*height*0.4 && bottom-top+1>=height*0.8,"icon with "+width+" px");
                }
            }
        }
    }
}
