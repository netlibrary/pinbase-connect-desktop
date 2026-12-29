using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using Forms = System.Windows.Forms;
using Row = System.Collections.Generic.Dictionary<string,object>;

namespace Pinbase {
    // The windows for agents and folders with messages as the worker sends them. No window is shown.
    static class FolderTests {
        const BindingFlags Any=BindingFlags.Instance|BindingFlags.Static|BindingFlags.NonPublic|BindingFlags.Public;
        static readonly JavaScriptSerializer json=new JavaScriptSerializer();
        static void Expect(bool ok,string message) { if(!ok) throw new Exception(message); }
        static object Field(object target,string name) { return target.GetType().GetField(name,Any).GetValue(target); }
        static bool Is(object target,string name) { return (bool)target.GetType().GetProperty(name,Any).GetValue(target,null); }
        static void Click(ButtonBase button) { button.RaiseEvent(new RoutedEventArgs(ButtonBase.ClickEvent)); }
        static List<Button> Buttons(object dialog) { return ((DockPanel)Field(dialog,"buttons")).Children.OfType<Button>().ToList(); }
        static string Title(object dialog) { return ((TextBlock)Field(dialog,"heading")).Text; }
        static bool Either(string text,string de,string en) { return text==de || text==en; }
        static string All(object dialog,string part="body") {
            var found=new List<string>();
            Action<object> walk=null;
            walk=node=>{
                var element=node as UIElement;
                if(element!=null && element.Visibility!=Visibility.Visible) return;
                var line=node as TextBlock;
                if(line!=null) found.Add(line.Text);
                else if(node is DependencyObject) foreach(var child in LogicalTreeHelper.GetChildren((DependencyObject)node)) walk(child);
                else if(node is string) found.Add((string)node);
            };
            walk(Field(dialog,part));
            return "|"+string.Join("|",found)+"|";
        }
        static bool Says(object dialog,string de,string en) { return All(dialog).Contains(de) || All(dialog).Contains(en); }

        internal static void Check(IDisposable app,object autostart) {
            var type=app.GetType();
            var sent=new List<Row>();
            int checks=0;
            type.GetField("write",Any).SetValue(app,(Action<string>)(line=>{
                var message=json.Deserialize<Row>(line);
                if((string)message["action"]!="agentsCheck") sent.Add(message);
                else { checks++;Expect(((string)message["path"]).Length>0,"the worker gets the current PATH"); }
            }));
            Action<object> send=m=>type.GetMethod("OnMessage",Any).Invoke(app,new object[]{json.Serialize(m)});
            Action<int> pump=ms=>{
                var end=DateTime.UtcNow.AddMilliseconds(ms);
                do { System.Threading.Thread.Sleep(5);Forms.Application.DoEvents(); } while(DateTime.UtcNow<end);
            };
            Action settle=()=>pump(100),read=()=>pump(1150);
            var tray=(Forms.NotifyIcon)Field(app,"tray");
            var menu=(Window)Field(Field(app,"menu"),"window");
            Func<string,Button> row=name=>(Button)menu.FindName(name);
            var rows=((StackPanel)menu.FindName("Approvals")).Children;
            Func<string,bool,object,object> agent=(tool,waiting,state)=>new {tool=tool,state=state,waiting=waiting,
                login=new {exe=@"C:\Test\missing\"+tool+".exe",args=tool=="codex"?new[]{"login"}:new[]{"auth","login"}}};
            Action<string,string> agents=(codex,claude)=>send(new {type="agents",items=new[]{agent("codex",false,codex),agent("claude",false,claude)}});

            // After connecting: what is there, one sign-in, then the first folder. Every other question waits.
            Expect(((StackPanel)menu.FindName("AgentGroup")).Visibility!=Visibility.Visible,"no agent before the first check");
            Expect(row("Folders").Visibility!=Visibility.Visible,"no folders before Pinbase has named them");
            agents("ready","login");
            Expect(AutomationProperties.GetName(row("Codex")).StartsWith("Codex: ") && row("Claude").Visibility==Visibility.Visible,"the menu names the state");
            send(new {type="online",notice="paired"});
            var window=Field(app,"agentsWindow");
            var win=(Window)Field(window,"win");
            Expect((bool)Field(window,"Shown") && Field(app,"autostartQuestion")==null,"the question about Windows waits for the agents");
            Expect(Either(Title(window),"Agenten auf diesem PC","Agents on this PC") && Either((string)Buttons(window)[0].Content,"Weiter mit Codex","Continue with Codex"),"goes on with the one that is ready");
            Func<string,Button> inside=name=>{
                Button found=null;
                Action<object> walk=null;
                walk=node=>{var b=node as Button;if(b!=null && AutomationProperties.GetName(b).StartsWith(name)) found=b;else if(node is DependencyObject) foreach(var child in LogicalTreeHelper.GetChildren((DependencyObject)node)) walk(child);};
                walk(Field(window,"body"));
                return found;
            };
            Click(inside("Claude Code"));
            Expect(Either(Title(window),"Melde dich bei Claude an","Sign in to Claude") && Says(window,"ließ sich nicht öffnen","could not be opened"),"says that the sign-in does not start");
            Expect(Says(window,"Anthropic","Anthropic") && Buttons(window).Count==2,"names where the password goes");
            agents("ready","checking");
            Expect(Either(Title(window),"Melde dich bei Claude an","Sign in to Claude"),"stays while a check runs");
            Click(Buttons(window)[0]);
            Expect(Either(Title(window),"Agenten auf diesem PC","Agents on this PC"),"back to the list");
            var kept=Buttons(window)[0];
            agents("ready","login");
            Expect(Buttons(window)[0]==kept,"an unchanged state leaves the window alone");
            Click(kept);
            Expect(Either(Title(window),"Codex ist bereit","Codex is ready"),"one is enough");
            agents("ready","ready");
            Expect(Either(Title(window),"Codex und Claude Code sind bereit","Codex and Claude Code are ready") && Buttons(window).Count==2,"both are ready");
            Click(Buttons(window)[0]);
            settle();
            Expect(!(bool)Field(window,"Shown") && !win.IsVisible,"later");
            Click(row("Claude"));
            Expect((bool)Field(window,"Shown") && Either(Title(window),"Agenten auf diesem PC","Agents on this PC") && Either((string)Buttons(window)[0].Content,"Schließen","Close"),"from the menu it only shows the state");
            agents("login","missing");
            Expect(Says(window,"Anleitung von Anthropic","guide from Anthropic"),"says what the button does");
            send(new {type="agents",items=new[]{agent("codex",true,"login"),agent("claude",false,"old")}});
            Expect(Says(window,"Aufträge warten","Tasks wait") && Says(window,"Version zu alt","Version too old"),"waiting tasks and an old version");
            Click(Buttons(window)[0]);
            settle();
            agents("ready","ready");

            // A request: both suggested, read only first. Nothing counts before the click.
            Func<object> dialog=()=>((IList)Field(app,"prompts"))[0];
            Func<object,string,ToggleButton> box=(d,name)=>(ToggleButton)Field(d,name);
            Action<string,bool,bool,long> request=(key,picks,claude,ms)=>send(new {type="ask",id="p-"+key,request=key,title="demo "+key,folder=@"C:\Test\"+key,pick=picks,claudeAvailable=claude,
                expires=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()+ms});
            int looked=checks;
            request("a",false,true,60000);
            Expect(checks==looked+1,"a request looks at the agents again");
            request("b",false,true,60000);
            var one=dialog();
            Expect(rows.Count==2 && (bool)Field(one,"Shown") && All(one).Contains(@"C:\Test\a") && Title(one).Contains("demo a"),"title and full path");
            Expect(box(one,"codex").IsChecked==true && box(one,"claude").IsChecked==true && box(one,"reads").IsChecked==true && box(one,"edits").IsChecked==false,"read only comes first");
            Expect(Says(one,"Bei „Nur lesen“ ändert Claude Code keine Dateien und führt keine Befehle aus. Was du gesperrt hast, bleibt gesperrt.","With “Read only”, Claude Code changes no files and runs no commands."),"what read only means");
            Click(Buttons(one)[1]);
            Expect(sent.Count==0 && !Buttons(one)[1].IsEnabled,"a window that just opened takes no click");
            read();
            Expect(Buttons(one).All(b=>b.IsEnabled && !b.IsDefault && !b.IsCancel),"open for an answer, Enter presses nothing");
            box(one,"codex").IsChecked=false;box(one,"claude").IsChecked=false;
            Expect(!Buttons(one)[1].IsEnabled && !Says(one,"Was darf Claude Code hier?","What can Claude Code do here?"),"somebody has to be chosen");
            box(one,"claude").IsChecked=true;
            Expect(Says(one,"Was darf Claude Code hier?","What can Claude Code do here?") && box(one,"reads").IsChecked==true,"rights only for Claude Code");
            Click(Buttons(one)[1]);
            Expect(sent.Count==1 && (string)sent[0]["action"]=="allow" && (string)sent[0]["id"]=="p-a" && (string)sent[0]["request"]=="a" && sent[0]["folder"]==null &&
                !(bool)sent[0]["codex"] && (string)sent[0]["claude"]=="read","sends exactly the choice");
            Expect((bool)Field(one,"Shown") && Is(one,"Saving") && !Buttons(one)[1].IsEnabled && !box(one,"claude").IsEnabled && rows.Count==1,"stays until it is saved");
            send(new {type="folderSaved",id="other",activate=false});
            Expect(Is(one,"Saving"),"somebody else’s answer changes nothing");
            send(new {type="folderSaved",id="p-a",activate=false});
            send(new {type="cancel",request="a"});
            settle();
            Expect(((IList)Field(app,"prompts")).Count==1 && Title(dialog()).Contains("demo b") && (bool)Field(dialog(),"Shown"),"then the next one");
            var two=dialog();
            read();
            box(two,"edits").IsChecked=true;
            Click(Buttons(two)[1]);
            Expect(sent.Count==2 && (bool)sent[1]["codex"] && (string)sent[1]["claude"]=="edit","both, and files may change");
            send(new {type="folderSaved",id="p-b",activate=true});
            Expect((bool)Field(two,"Shown") && Either(Title(two),"In Pinbase einmal „Aktivieren“ wählen","Choose “Enable” once in Pinbase"),"one more step in Pinbase");
            send(new {type="cancel",request="b"});
            Expect((bool)Field(two,"Shown"),"and that stays to be read");
            ((Window)Field(two,"win")).Close();
            settle();
            Expect(((IList)Field(app,"prompts")).Count==0 && sent.Count==2,"closing that sends nothing");

            // Closing declines, a mistake is told in the window, and an agent that is not here cannot be chosen.
            request("c",false,true,60000);
            ((Window)Field(dialog(),"win")).Close();
            settle();
            Expect(sent.Count==3 && (string)sent[2]["action"]=="deny" && (string)sent[2]["request"]=="c" && rows.Count==0,"closing declines");
            foreach(string error in new[]{"saveError","folderError"}) {
                request("d",false,true,60000);
                read();
                Click(Buttons(dialog())[1]);
                send(new {type=error,id="p-d"});
                Expect(Either(Title(dialog()),"Nicht freigegeben","Not allowed") && Buttons(dialog()).Count==1,"tells it in the window: "+error);
                ((Window)Field(dialog(),"win")).Close();
                settle();
                Expect(((IList)Field(app,"prompts")).Count==0,"gone after "+error);
            }
            tray.BalloonTipText="";
            send(new {type="saveError"});
            Expect(tray.BalloonTipText!="","without a window in a balloon");
            agents("ready","missing");
            sent.Clear();
            request("e",false,true,60000);
            Expect(!box(dialog(),"claude").IsEnabled && box(dialog(),"claude").IsChecked==false && Says(dialog(),"Auf diesem PC nicht gefunden","Not found on this PC"),"not here, not to choose");
            agents("ready","ready");
            Expect(box(dialog(),"claude").IsEnabled && box(dialog(),"claude").IsChecked==false,"there after an installation, but not chosen by itself");
            send(new {type="cancel",request="e"});
            agents("ready","login");
            request("f",false,true,60000);
            Expect(box(dialog(),"claude").IsEnabled && box(dialog(),"claude").IsChecked==false,"without a sign-in it is not suggested");
            send(new {type="cancel",request="f"});
            agents("ready","ready");

            // Saving takes as long as the request is open. Then it says so.
            request("g",false,true,1600);
            read();
            Click(Buttons(dialog())[1]);
            pump(700);
            Expect(Either(Title(dialog()),"Anfrage nicht mehr offen","Request no longer open"),"ran out while saving");
            ((Window)Field(dialog(),"win")).Close();
            settle();

            // A server that does not know Claude Code yet, and a folder that has to be picked here.
            sent.Clear();
            request("h",true,false,60000);
            var pick=dialog();
            Expect(!All(pick).Contains("Claude Code"),"no Claude Code without the server");
            string chosen=null;
            pick.GetType().GetField("pick",Any).SetValue(pick,(Func<Window,string,string>)((owner,folder)=>chosen));
            read();
            Click(Buttons(pick)[1]);
            Expect(sent.Count==0 && Is(pick,"Waiting") && All(pick).Contains(@"C:\Test\h"),"no choice, no change");
            chosen=@"C:\Test\H";
            Click(Buttons(pick)[1]);
            Click(Buttons(pick)[1]);
            Expect(sent.Count==0 && All(pick).Contains(@"C:\Test\H") && !Buttons(pick)[1].IsEnabled,"shows the picked folder before the yes");
            read();
            Click(Buttons(pick)[1]);
            Expect(sent.Count==1 && (string)sent[0]["folder"]==@"C:\Test\H" && (bool)sent[0]["codex"] && sent[0]["claude"]==null,"the picked folder, Codex only");
            send(new {type="folderSaved",id="p-h",activate=false});
            settle();

            // The allowed folders and changing them
            sent.Clear();
            Func<object,object,object[],object> folders=(codex,claude,more)=>new {type="folders",claudeAvailable=true,items=new[]{(object)new {id="x",title="demo",folder=@"C:\Test\x",codex=codex,claude=claude}}.Concat(more).ToArray()};
            var other=new {id="y",title="other",folder=@"C:\Test\y",codex=false,claude="read"};
            send(folders(true,"edit",new object[]{other}));
            Expect(AutomationProperties.GetName(row("Folders")).EndsWith(": 2"),"the menu counts them");
            Click(row("Folders"));
            var list=Field(app,"folders");
            Expect((bool)Field(list,"Shown") && Says(list,"Claude Code: Dateien ändern","Claude Code: change files") && Says(list,"Claude Code: nur lesen","Claude Code: read only"),"who may do what");
            Func<string,object> open=id=>{
                type.GetMethod("ChangeFolder",Any).Invoke(app,new[]{((IEnumerable)Field(list,"Items")).Cast<Row>().First(i=>(string)i["id"]==id)});
                return Field(app,"change");
            };
            var edit=open("x");
            Expect(box(edit,"codex").IsChecked==true && box(edit,"claude").IsChecked==true && box(edit,"edits").IsChecked==true && Either((string)Buttons(edit)[1].Content,"Speichern","Save"),"starts with what is saved");
            read();
            box(edit,"reads").IsChecked=true;
            Click(Buttons(edit)[1]);
            Expect(sent.Count==1 && (string)sent[0]["action"]=="folderSave" && (string)sent[0]["id"]=="x" && (bool)sent[0]["codex"] && (string)sent[0]["claude"]=="read" && !sent[0].ContainsKey("request"),"sends the change");
            send(new {type="saveError",id="x"});
            Expect((bool)Field(edit,"Shown") && Is(edit,"Waiting") && box(edit,"reads").IsChecked==true && Says(edit,"Änderung nicht gespeichert.","Change not saved."),"keeps the choice after an error");
            read();
            Click(Buttons(edit)[1]);
            Expect(sent.Count==2,"and tries again");
            send(folders(true,"read",new object[]{other}));
            send(new {type="folderSaved",id="x",activate=false});
            settle();
            Expect(Field(app,"change")==null && sent.Count==2,"closed once it is saved");
            edit=open("x");
            read();
            Click(Buttons(edit)[1]);
            settle();
            Expect(sent.Count==2 && Field(app,"change")==null,"nothing changed, nothing sent");
            agents("ready","missing");
            edit=open("x");
            read();
            Expect(box(edit,"claude").IsEnabled && box(edit,"claude").IsChecked==true,"an agent that is gone can still be taken away");
            box(edit,"codex").IsChecked=false;box(edit,"claude").IsChecked=false;
            Click(Buttons(edit)[1]);
            Expect(sent.Count==2 && Title(edit).Contains("demo") && Either((string)Buttons(edit)[1].Content,"Freigabe beenden","Stop allowing"),"asks before the approval ends");
            Click(Buttons(edit)[1]);
            Expect(sent.Count==2,"a double click does not end it");
            read();
            Click(Buttons(edit)[0]);
            Expect(box(edit,"codex").IsChecked==false,"back to the choice");
            read();
            Click(Buttons(edit)[1]);
            read();
            Click(Buttons(edit)[1]);
            Expect(sent.Count==3 && !(bool)sent[2]["codex"] && sent[2]["claude"]==null,"ends the approval");
            send(new {type="folders",claudeAvailable=true,items=new[]{other}});
            send(new {type="folderSaved",id="x",activate=false});
            settle();
            edit=open("y");
            send(new {type="folders",claudeAvailable=true,items=new object[0]});
            Expect(Field(app,"change")==null && ((IList)Field(list,"Items")).Count==0,"a folder that is gone takes its window along");
            agents("ready","ready");

            // The question about Windows comes once no window is open.
            send(new {type="online"});
            Expect(Field(app,"autostartQuestion")==null,"not next to the folders");
            ((Window)Field(list,"win")).Close();
            settle();
            request("i",false,true,60000);
            send(new {type="online"});
            Expect(Field(app,"autostartQuestion")==null,"not next to a request");
            send(new {type="cancel",request="i"});
            send(new {type="online"});
            Expect(Field(app,"autostartQuestion")!=null,"then it comes");
            ((IDisposable)Field(app,"autostartQuestion")).Dispose();

            // Quitting names what it waits for and takes no more answers. An update that still loads does not come any more.
            Action<string,string> update=(version,state)=>Field(app,"menu").GetType().GetMethod("SetUpdate",Any).Invoke(Field(app,"menu"),new object[]{version,state});
            var offer=(StackPanel)menu.FindName("UpdateGroup");
            update("9.9.9","loading");
            request("j",false,true,60000);
            sent.Clear();
            Click(row("Quit"));
            Expect(sent.Count==1 && (string)sent[0]["action"]=="stop" && ((IList)Field(app,"prompts")).Count==0 && !row("Quit").IsEnabled && !row("Folders").IsEnabled,"stops once");
            var waits=(TextBlock)menu.FindName("Finishing");
            Expect(waits.Visibility!=Visibility.Visible,"nothing to wait for yet");
            send(new {type="finishing",items=new[]{new {tool="codex",title="demo"}}});
            Expect(offer.Visibility!=Visibility.Visible && waits.Visibility==Visibility.Visible && Either(waits.Text,"Wird beendet, sobald Codex in „demo“ fertig ist.","Quits when Codex in “demo” finishes."),"names the agent and the folder");
            send(new {type="finishing",items=new[]{new {tool="codex"},new {tool="claude"}}});
            Expect(Either(waits.Text,"Wird beendet, sobald Codex und Claude Code fertig sind.","Quits when Codex and Claude Code finish."),"names both");
            send(new {type="finishing",items=new object[0]});
            Expect(waits.Visibility!=Visibility.Visible,"done");
            update("9.9.9","waiting");
            send(new {type="finishing",items=new[]{new {tool="codex",title="demo"}}});
            Expect(offer.Visibility==Visibility.Visible && waits.Visibility!=Visibility.Visible && Either(((TextBlock)menu.FindName("UpdateHint")).Text,"Neustart, sobald Codex in „demo“ fertig ist.","Restarting when Codex in “demo” finishes."),"an update that is ready restarts the app");
            request("k",false,true,60000);
            Expect(((IList)Field(app,"prompts")).Count==0,"no question while quitting");

            var join=type.Assembly.GetType("Pinbase.Agents",true).GetMethod("Join",Any);
            Expect((string)join.Invoke(null,new object[]{new[]{@"C:\a; C:\b;",null,@"c:\A;C:\new"}})==@"C:\a;C:\b;C:\new","each folder of the PATH once, in order");
            Console.WriteLine("Agents, folder approvals, changes and quitting passed.");
        }
    }
}
