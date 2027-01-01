using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Forms.Integration;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Interop;
using System.Windows.Threading;
using Row=System.Collections.Generic.Dictionary<string,object>;

namespace Pinbase {
    sealed class McpDialog:IDisposable {
        readonly Func<string,string,string> T;
        readonly Action<string> send;
        readonly Action finish;
        readonly Window win;
        readonly StackPanel body=new StackPanel{Margin=new Thickness(24,18,24,18)};
        readonly StackPanel buttons=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right};
        readonly DispatcherTimer timer=new DispatcherTimer{Interval=TimeSpan.FromSeconds(1)};
        const string ink="#101E41",muted="#42516D",blue="#2456DC",green="#146C37",amber="#885207";
        bool closing, complete, prepared;
        long expires;
        public string Id,Label,Description;

        static Brush ColorOf(string c){return (Brush)new BrushConverter().ConvertFromString(c);}
        static TextBlock Text(string text,double size=14,string color=ink,bool bold=false){
            return new TextBlock{Text=text,TextWrapping=TextWrapping.Wrap,FontSize=size,LineHeight=size*1.42,
                FontWeight=bold?FontWeights.SemiBold:FontWeights.Normal,Foreground=ColorOf(color),VerticalAlignment=VerticalAlignment.Center};
        }
        static Border Box(UIElement child,string fill,string border,int padding=13){
            return new Border{Child=child,CornerRadius=new CornerRadius(10),Background=ColorOf(fill),Padding=new Thickness(padding),
                BorderBrush=ColorOf(border),BorderThickness=new Thickness(1),Margin=new Thickness(0,14,0,0)};
        }
        static FrameworkElement Mark(string path,string color,string fill,double size){
            var p=new System.Windows.Shapes.Path{Data=Geometry.Parse(path),Stroke=ColorOf(color),StrokeThickness=1.9,
                StrokeStartLineCap=PenLineCap.Round,StrokeEndLineCap=PenLineCap.Round,StrokeLineJoin=PenLineJoin.Round,Stretch=Stretch.Uniform};
            return new Border{Width=size,Height=size,Child=p,Padding=new Thickness(size*.21),Background=ColorOf(fill),
                Margin=new Thickness(0,0,11,0),CornerRadius=new CornerRadius(10),VerticalAlignment=VerticalAlignment.Center};
        }
        internal static FrameworkElement ToolMark(bool codex){
            return codex?Mark("M4,5L11,12 4,19 M12,19H20",blue,"#EAF1FF",34):
                Mark("M12,1V23 M1,12H23 M4,4L20,20 M4,20L20,4 M8,2L16,22 M2,8L22,16 M2,16L22,8 M8,22L16,2","#D96D38","#FFF0E9",34);
        }
        void ButtonFor(string label,Action onClick,bool primary=false,Panel parent=null){
            var button=new Button{Content=label,MinHeight=38,MinWidth=87,Cursor=System.Windows.Input.Cursors.Hand,
                Margin=new Thickness(8,0,0,0),Padding=new Thickness(14,6,14,6),FontSize=14,FontWeight=FontWeights.SemiBold,
                Foreground=primary?Brushes.White:ColorOf(muted),Background=primary?ColorOf("#2B62E6"):Brushes.White,
                BorderBrush=primary?ColorOf("#2B62E6"):ColorOf("#C6CFEA"),BorderThickness=new Thickness(1)};
            button.Template=(ControlTemplate)XamlReader.Parse("<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation' TargetType='Button'><Border Name='Surface' Background='{TemplateBinding Background}' BorderBrush='{TemplateBinding BorderBrush}' BorderThickness='1' CornerRadius='8' Padding='{TemplateBinding Padding}'><ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/></Border><ControlTemplate.Triggers><Trigger Property='IsMouseOver' Value='True'><Setter TargetName='Surface' Property='Opacity' Value='0.83'/></Trigger></ControlTemplate.Triggers></ControlTemplate>");
            button.Click+=(s,e)=>onClick();
            (parent??buttons).Children.Add(button);
        }
        public McpDialog(string id,Func<string,string,string> translate,System.Drawing.Icon icon,Action<string> action,Action end){
            Id=id;T=translate;send=action;finish=end;
            win=new Window{Title="Pinbase Desktop",Width=470,SizeToContent=SizeToContent.Height,WindowStartupLocation=WindowStartupLocation.CenterScreen,
                MaxHeight=Math.Min(730,SystemParameters.WorkArea.Height-32),ResizeMode=ResizeMode.NoResize,Background=Brushes.White,
                FontFamily=new FontFamily("Segoe UI"),UseLayoutRounding=true,Icon=Imaging.CreateBitmapSourceFromHIcon(icon.Handle,Int32Rect.Empty,System.Windows.Media.Imaging.BitmapSizeOptions.FromEmptyOptions())};
            var layout=new DockPanel();
            var footer=new Border{Child=buttons,Padding=new Thickness(18,15,22,15),Background=ColorOf("#F8FAFF"),BorderThickness=new Thickness(0,1,0,0),BorderBrush=ColorOf("#E1E6F4")};
            DockPanel.SetDock(footer,Dock.Bottom);layout.Children.Add(footer);
            layout.Children.Add(new ScrollViewer{Content=body,VerticalScrollBarVisibility=ScrollBarVisibility.Auto});
            win.Content=layout;
            win.Closing+=(s,e)=>{if(!closing){e.Cancel=true;win.Hide();}};
            win.PreviewKeyDown+=(s,e)=>{if(e.Key==System.Windows.Input.Key.Escape)win.Hide();};
            timer.Tick+=(s,e)=>{if(!complete && DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>expires)finish();};
        }
        public void Open(){
            if(!prepared){ElementHost.EnableModelessKeyboardInterop(win);prepared=true;}
            win.Show();win.Activate();
        }
        public void Dispose(){closing=true;timer.Stop();win.Close();}
        string Status(string state){
            switch(state){
                case "ready":return T("Erkannt","Detected");
                case "installing":return T("Richte ein …","Setting up…");
                case "testing":return T("Prüfe Zugriff …","Checking…");
                case "verified":return T("Geprüft","Verified");
                case "listed":return T("Liste abgerufen","Tools listed");
                case "conflict":return T("Namenskonflikt","Name conflict");
                case "missing":return T("Nicht gefunden","Not found");
                case "restart":return T("Neu öffnen","Reopen");
                case "lost":return T("Zugang fehlt","Key missing");
                case "expired":return T("Anfrage ungültig","Request invalid");
                default:return T("Prüfung fehlgeschlagen","Check failed");
            }
        }
        static IEnumerable<Row> Rows(Row msg,string field){return ((IEnumerable)msg[field]).Cast<Row>();}
        public void Render(Row msg){
            body.Children.Clear();buttons.Children.Clear();
            expires=Convert.ToInt64(msg["expires"]);
            var targets=Rows(msg,"targets").ToList();
            var states=targets.Select(t=>(string)t["state"]).ToList();
            var permissions=targets.SelectMany(t=>Rows(t,"permissions")).ToList();
            bool docs=permissions.Any(p=>p["probe"]!=null);
            bool read=permissions.All(p=>(bool)p["read"]);
            var servers=permissions.Select(p=>(string)p["server"]).Distinct().ToList();
            string service=servers.Count==1 && servers[0].Length<31?servers[0]:T("MCP-Zugänge","MCP tools");
            bool busy=states.Any(x=>x=="installing"||x=="testing");
            bool conflict=states.Contains("conflict");
            complete=states.All(x=>x=="verified"||x=="listed");
            timer.IsEnabled=!complete;
            bool retry=!busy&&!complete&&states.Any(x=>x!="ready"&&x!="listed"&&x!="verified");
            bool reset=states.Contains("expired")||states.Contains("lost");
            string project=(string)msg["title"];
            Label=complete?T("Einrichtung abgeschlossen","Setup complete"):busy?T("Einrichtung läuft …","Setting up…"):
                String.Format(T("{0} einrichten","Set up {0}"),service);
            Description=project+" · "+String.Join(" · ",targets.Select(t=>(string)t["tool"]=="codex"?"Codex":"Claude Code"));
            var heading=new DockPanel();
            heading.Children.Add(complete?Mark("M10,1A9,9 0 1 1 9.99,1 M6,10L9,13 14,7",green,"#E6F7EE",46):
                Mark("M12,6Q7,3 2,5V19Q7,17 12,20Q17,17 22,19V5Q17,3 12,6V20",blue,"#E9EFFF",46));
            var title=new StackPanel();
            title.Children.Add(Text(T("Projekt ","Project ")+project,13,muted));
            title.Children.Add(Text(complete?T("Einrichtung abgeschlossen","Setup complete"):busy?Label:
                conflict?T("Separat einrichten?","Use a different name?"):retry?T("Zugang prüfen","Check access"):Label+"?",22,ink,true));
            heading.Children.Add(title);body.Children.Add(heading);
            if(!complete&&!busy&&!retry){
                var intro=Text(T("Desktop richtet für jedes Programm einen eigenen Zugang ein. ","Desktop sets up a separate connection for each app. ")+
                  (docs?T("Zum Test sucht es mit Context7 nach Vue.","It searches for Vue with Context7 as a test."):T("Zum Test ruft es die Werkzeugliste ab.","It checks the list of available tools.")),14,muted);
                intro.Margin=new Thickness(0,13,0,0);body.Children.Add(intro);
            }
            var path=Text(Environment.MachineName+"  ·  "+msg["folder"],13,muted,true);
            path.Margin=new Thickness(0,13,0,0);body.Children.Add(path);
            var list=new StackPanel();
            foreach(var t in targets){
                if(list.Children.Count>0)list.Children.Add(new Border{Height=1,Background=ColorOf("#E1E6F4")});
                string state=(string)t["state"];
                bool codex=(string)t["tool"]=="codex";
                var row=new DockPanel{Margin=new Thickness(13,11,13,11)};
                var status=Text(Status(state),13,state=="verified"||state=="ready"||state=="listed"?green:
                    state=="installing"||state=="testing"?blue:amber,true);
                DockPanel.SetDock(status,Dock.Right);row.Children.Add(status);
                row.Children.Add(ToolMark(codex));
                var label=new StackPanel{VerticalAlignment=VerticalAlignment.Center};
                label.Children.Add(Text(codex?"Codex":"Claude Code",14,ink,true));
                if(state=="verified")label.Children.Add(Text(T("Vue-Abfrage erfolgreich","Vue query successful"),12.5,muted));
                else if(!complete)label.Children.Add(Text(String.Join(", ",Rows(t,"permissions").Select(p=>(string)p["host"]).Distinct()),12,muted));
                row.Children.Add(label);list.Children.Add(row);
            }
            body.Children.Add(Box(list,"White","#C6CFEA",0));
            if(!complete&&!busy){
                var rights=new StackPanel();
                rights.Children.Add(Text(read?T("Nur Lesezugriff","Read-only access"):T("Änderungen möglich","Changes possible"),14,read?ink:amber,true));
                rights.Children.Add(Text(docs&&permissions.All(p=>p["probe"]!=null)?
                  T("Bibliotheken und Dokumentation suchen.","Find libraries and documentation."):
                  String.Join(", ",servers),13.5,muted));
                body.Children.Add(Box(rights,read?"#F3F6FE":"#FFF7E8","Transparent"));
                var detail=T("Desktop ergänzt die MCP-Einstellungen für diesen Ordner. Die Schlüssel liegen getrennt vom Projekt. Bestehende Einträge bleiben erhalten.",
                             "Desktop adds MCP settings for this folder. Keys are stored outside the project. Existing entries are preserved.");
                foreach(var t in targets)detail+="\n\n"+((string)t["tool"]=="codex"?"Codex":"Claude Code")+" · "+String.Join(", ",Rows(t,"permissions").Select(p=>(string)p["name"]));
                body.Children.Add(new Expander{Header=T("Was wird geändert?","What changes?"),Foreground=ColorOf(blue),Margin=new Thickness(0,12,0,0),
                    Content=Text(detail,13,muted)});
            }
            if(busy){
                body.Children.Add(Box(Text(T("Den Fortschritt findest du im Pinbase-Menü der Taskleiste.","You can follow progress in the Pinbase tray menu."),14,muted),"#F3F6FE","Transparent"));
            }else if(complete){
                var box=new StackPanel();
                box.Children.Add(Text(T("Im nächsten Chat ausprobieren","Try it in your next chat"),14,ink,true));
                string sample=docs?T("Zeig mir mit Context7, wie ich in Vue ein Formular validiere.","Use Context7 to show me how to validate a form in Vue."):
                    T("Welche Werkzeuge stellt Pinbase in diesem Projekt bereit?","Which tools does Pinbase provide in this project?");
                box.Children.Add(new TextBox{Text=sample,IsReadOnly=true,TextWrapping=TextWrapping.Wrap,BorderThickness=new Thickness(0),
                    FontSize=14,Margin=new Thickness(0,6,0,0),Background=Brushes.Transparent,Foreground=ColorOf(muted)});
                body.Children.Add(Box(box,"#F3F6FE","Transparent"));
                var note=Text(T("Öffne dafür einen neuen Chat in diesem Projekt. Freigaben verwaltest du in Agents.","Open a new chat in this project. Manage access in Agents."),13.5,muted);
                note.Margin=new Thickness(0,12,0,0);body.Children.Add(note);
            }else if(retry){
                var message=states.Contains("expired")?T("Starte die Einrichtung in Agents erneut. Prüfe zuvor die Verbindung und die Freigabe.","Check connection and permissions, then restart setup in Agents."):
                states.Contains("lost")?T("Der lokale Zugang fehlt. Widerrufe den bisherigen Schlüssel in Agents und starte die Einrichtung erneut.","Local access is missing. Revoke the previous key in Agents and start again."):
                conflict?T("Der Name „pinbase-tools“ ist belegt. Desktop behält den vorhandenen Eintrag und verwendet „pinbase-tools-2“, sofern der Name frei ist.","The name pinbase-tools is taken. Desktop keeps it and adds pinbase-tools-2 if available."):
                states.Contains("missing") && targets.Any(t=>(string)t["tool"]=="claude" && (string)t["state"]=="missing")?T("Installiere die fehlende CLI. Für Claude Code in PowerShell winget install Anthropic.ClaudeCode ausführen, im neuen Terminal claude starten und anmelden. Danach Pinbase Desktop neu starten.","Install the missing CLI. For Claude Code run winget install Anthropic.ClaudeCode in PowerShell, open a new terminal, run claude and sign in. Restart Pinbase Desktop."):
                states.Contains("missing")?T("Prüfe, ob das fehlende Programm als Windows-CLI installiert ist. Starte danach Pinbase Desktop erneut.","Check that the Windows CLI is installed, then restart Pinbase Desktop."):
                states.Contains("restart")?T("Öffne das Programm im Projekt neu und prüfe erneut. Prüfe bei Codex auch, ob du dem Projekt vertraust.","Reopen the project and check again. For Codex, also check project trust."):
                T("Prüfe den Zugriff auf den Projektordner und die Verbindung in Connect. Versuche es danach erneut.","Check folder access and the connection in Connect, then try again.");
                body.Children.Add(Box(Text(message,14,"#70430B"),"#FFF7E8","#F4E3BF"));
            }
            Action agents=()=>{Guid g;if(Guid.TryParse((string)msg["project"],out g))Process.Start("https://pinbase.app/app/agents/project/"+g+"/tools");};
            if(complete){
                ButtonFor(T("Zu Agents","Open Agents"),agents);
                ButtonFor(T("Fertig","Done"),finish,true);
            }else if(busy)ButtonFor(T("Im Hintergrund fortsetzen","Continue in background"),win.Hide);
            else{
                ButtonFor(T("Später","Later"),win.Hide);
                if(reset)ButtonFor(T("Zu Agents","Open Agents"),agents,true);
                else ButtonFor(conflict?T("Separat hinzufügen","Add separately"):retry?T("Erneut prüfen","Check again"):T("Einrichten","Set up"),
                    ()=>{buttons.IsEnabled=false;send(conflict?"mcpSeparate":"mcpInstall");},true);
            }
            buttons.IsEnabled=true;
        }
    }
}
