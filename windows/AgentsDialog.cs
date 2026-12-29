using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Forms.Integration;
using System.Windows.Input;
using System.Windows.Threading;

namespace Pinbase {
    // Shows whether Codex and Claude Code are ready on this PC and helps with what is missing.
    // Right after connecting it leads on to the first folder.
    sealed class AgentsDialog:IDisposable {
        readonly Func<string,string,string> T;
        readonly Agents agents;
        readonly Action check,computers,changed;
        readonly Window win;
        readonly StackPanel body=new StackPanel{Margin=new Thickness(24,20,24,22)};
        readonly DockPanel buttons=new DockPanel{LastChildFill=false};
        // The worker looks again as long as the window is open.
        readonly DispatcherTimer again=new DispatcherTimer{Interval=TimeSpan.FromSeconds(3)};
        TextBlock heading;
        // Opened by a new connection, and gone on with the agent that is ready
        bool first,step;
        // The agent whose sign-in is open
        Agent login;
        Process console;
        bool blocked;
        string drawn;
        bool closing,prepared;
        public bool Shown;

        // check asks the worker for the current state, computers opens the page in Pinbase.
        internal AgentsDialog(Func<string,string,string> translate,System.Drawing.Icon icon,Agents list,Action check,Action computers,Action changed) {
            T=translate;agents=list;this.check=check;this.computers=computers;this.changed=changed;
            win=HooksDialog.WindowOf(icon,600,body,buttons);
            win.SizeChanged+=(s,e)=>Ui.KeepOnScreen(win);
            win.PreviewKeyDown+=(s,e)=>{if(e.Key==Key.Escape){e.Handled=true;win.Close();}};
            again.Tick+=(s,e)=>check();
            win.Closing+=(s,e)=>{
                again.Stop();
                if(closing)return;
                e.Cancel=true;
                Shown=first=step=false;login=null;
                win.Hide();
                win.Dispatcher.BeginInvoke(changed);
            };
            Render();
        }
        internal void Open(bool visible,bool connected) {
            if(connected){first=true;step=false;}
            Shown=true;
            Render();
            check();
            if(!visible)return;
            if(!prepared){ElementHost.EnableModelessKeyboardInterop(win);prepared=true;}
            Ui.KeepOnScreen(win);
            again.Start();
            win.Show();win.Activate();
            heading.Focus();
        }
        public void Dispose() { closing=true;win.Close();if(console!=null)console.Dispose(); }

        void SignIn(Agent agent) {
            blocked=false;
            EndSignIn();
            try { console=agent.SignIn(); } catch { blocked=true; }
            login=agent;
            Render();
        }
        // Two sign-ins at the same time get in each other's way.
        void EndSignIn() {
            if(console==null)return;
            try { if(!console.HasExited)console.Kill(); } catch(InvalidOperationException) {} catch(System.ComponentModel.Win32Exception) {}
            console.Dispose();console=null;
        }

        void Head(string glyph,string context,string title) {
            heading=HooksDialog.Text(title,21,Ui.Ink,true);
            heading.Focusable=true;heading.FocusVisualStyle=null;
            body.Children.Add(HooksDialog.Heading(glyph,context,heading));
        }
        void Add(string text,double top,double size=13) {
            var line=HooksDialog.Text(text,size,Ui.Muted);
            line.Margin=new Thickness(0,top,0,0);
            body.Children.Add(line);
        }
        UIElement Line(Agent agent) {
            var row=new DockPanel{Margin=new Thickness(15,13,15,13)};
            var mark=Ui.Glyph(Ui.Terminal,20,Ui.Blue);mark.HorizontalAlignment=HorizontalAlignment.Center;
            row.Children.Add(new Border{Width=38,Height=38,CornerRadius=new CornerRadius(10),Background=HooksDialog.ColorOf("#E1E7FF"),Margin=new Thickness(0,0,12,0),VerticalAlignment=VerticalAlignment.Center,Child=mark});
            FrameworkElement right=null;
            string says;
            switch(agent.State) {
                case "ready":
                    says=T("Installiert und angemeldet","Installed and signed in");
                    right=Ui.Status(Ui.Done,T("Bereit","Ready"),Ui.Green);break;
                case "login":
                    says=agent.Waiting?T("Aufträge warten, bis du wieder angemeldet bist.","Tasks wait until you are signed in again."):T("Installiert, noch nicht angemeldet","Installed, not signed in yet");
                    if(agent.CanSignIn)right=Ui.ButtonOf(T("Anmelden","Sign in"),true,Dock.Right,()=>SignIn(agent));
                    break;
                case "missing":
                    says=T("Auf diesem PC nicht gefunden","Not found on this PC");
                    right=Ui.ButtonOf(T("Installieren","Install"),false,Dock.Right,()=>agent.OpenGuide(T),true);break;
                case "old":
                    says=null;
                    right=Ui.ButtonOf(T("Aktualisieren","Update"),true,Dock.Right,()=>agent.OpenGuide(T));break;
                case "failed":
                    says=T("Lässt sich gerade nicht prüfen. Pinbase versucht es weiter.","Can’t be checked right now. Pinbase keeps trying.");break;
                default:
                    says=T("Wird geprüft …","Checking…");break;
            }
            if(right!=null) {
                right.Margin=new Thickness(12,0,0,0);right.VerticalAlignment=VerticalAlignment.Center;
                var button=right as Button;
                if(button!=null)System.Windows.Automation.AutomationProperties.SetName(button,agent.Name+": "+(button.Content as string??T("Installieren","Install")));
                DockPanel.SetDock(right,Dock.Right);row.Children.Add(right);
            }
            var lines=new StackPanel{VerticalAlignment=VerticalAlignment.Center};
            lines.Children.Add(HooksDialog.Text(agent.Name,14,Ui.Ink,true));
            lines.Children.Add(says==null?(UIElement)Ui.Status(Ui.Warning,T("Version zu alt","Version too old"),Ui.Amber):HooksDialog.Text(says,13,Ui.Muted));
            row.Children.Add(lines);
            return row;
        }
        void List(IEnumerable<Agent> shown) {
            var rows=new StackPanel();
            foreach(var agent in shown) {
                if(rows.Children.Count>0)rows.Children.Add(HooksDialog.Divider());
                rows.Children.Add(Line(agent));
            }
            var box=HooksDialog.Box(rows);box.Margin=new Thickness(0,18,0,0);
            body.Children.Add(box);
        }
        // Checks come in every few seconds. Only a change draws the window anew, so the focus stays where it is.
        internal void Render() {
            if(login!=null && login.State!="login")login=null;
            string state=string.Join("|",agents.Items.Select(a=>a.Tool+a.State+a.Waiting+a.CanSignIn))+first+step+blocked+(login==null?"":login.Tool);
            if(state==drawn)return;
            drawn=state;
            bool focused=body.IsKeyboardFocusWithin || buttons.IsKeyboardFocusWithin;
            body.Children.Clear();buttons.Children.Clear();
            string machine=Environment.MachineName,connected=String.Format(T("{0} ist verbunden","{0} is connected"),machine);
            var ready=agents.Items.Where(a=>a.Ready).ToList();
            var missing=agents.Items.Where(a=>a.State=="missing").ToList();
            if(login!=null) {
                var agent=login;
                Head(Ui.Terminal,null,String.Format(T("Melde dich bei {0} an","Sign in to {0}"),agent.Account));
                if(blocked)Add(T("Die Anmeldung ließ sich nicht öffnen. Versuche es noch einmal.","The sign-in could not be opened. Please try again."),18,14);
                else {
                    var wait=Ui.Spinner(T("Hier geht es weiter, sobald du angemeldet bist.","This continues once you are signed in."));
                    wait.Margin=new Thickness(0,18,0,0);body.Children.Add(wait);
                }
                Add(String.Format(T("Du meldest dich direkt bei {0} an. Pinbase sieht dein Passwort nicht.","You sign in directly with {0}. Pinbase does not see your password."),agent.Maker),16);
                buttons.Children.Add(Ui.ButtonOf(T("Abbrechen","Cancel"),false,Dock.Left,()=>{EndSignIn();login=null;Render();}));
                buttons.Children.Add(Ui.ButtonOf(T("Anmeldung erneut öffnen","Open sign-in again"),false,Dock.Right,()=>SignIn(agent)));
            } else if(first && ready.Count>0 && (step || ready.Count==agents.Items.Count)) {
                string names=Agents.And(T,ready.Select(a=>a.Name));
                bool two=ready.Count>1;
                Head(Ui.Done,connected,String.Format(two?T("{0} sind bereit","{0} are ready"):T("{0} ist bereit","{0} is ready"),names));
                List(ready);
                Add(T("Wähle jetzt den Ordner deines Projekts. ","Now choose the folder of your project. ")+(two?T("Nur dort nehmen sie Aufträge aus Pinbase an.","They accept tasks from Pinbase only there."):
                    String.Format(T("Nur dort nimmt {0} Aufträge aus Pinbase an.","{0} accepts tasks from Pinbase only there."),names)),18,14);
                buttons.Children.Add(Ui.ButtonOf(T("Später","Later"),false,Dock.Left,win.Close));
                buttons.Children.Add(Ui.ButtonOf(T("Ordner auswählen","Choose folder"),true,Dock.Right,()=>{win.Close();computers();}));
            } else {
                Head(Ui.Terminal,first?connected:machine,T("Agenten auf diesem PC","Agents on this PC"));
                List(agents.Items);
                if(missing.Count==1)Add(String.Format(T("„Installieren“ öffnet die Anleitung von {0}. Danach erkennt Pinbase {1} von selbst.","“Install” opens the guide from {0}. Pinbase then detects {1} on its own."),missing[0].Maker,missing[0].Name),18);
                else if(missing.Count>1)Add(T("„Installieren“ öffnet die Anleitung des Anbieters. Danach erkennt Pinbase den Agenten von selbst.","“Install” opens the provider’s guide. Pinbase then detects the agent on its own."),18);
                if(first && agents.Items.Count>1)Add(T("Einer genügt. Den anderen kannst du jederzeit nachholen.","One is enough. You can add the other at any time."),missing.Count>0?6:18);
                if(first && ready.Count>0)buttons.Children.Add(Ui.ButtonOf(String.Format(T("Weiter mit {0}","Continue with {0}"),ready[0].Name),false,Dock.Right,()=>{step=true;Render();}));
                else buttons.Children.Add(Ui.ButtonOf(first?T("Später","Later"):T("Schließen","Close"),false,Dock.Right,win.Close));
            }
            if(focused)heading.Focus();
        }
        // Draws every state once, without showing a window. The list given to it changes.
        internal bool Check() {
            foreach(string state in new[]{"checking","missing","login","old","failed","ready"})foreach(bool now in new[]{false,true}) {
                var login=new Dictionary<string,object>{{"exe",@"C:\Test\claude.exe"},{"args",new[]{"auth","login"}}};
                agents.Read(new[]{new Dictionary<string,object>{{"tool","codex"},{"state","ready"},{"waiting",false},{"login",null}},new Dictionary<string,object>{{"tool","claude"},{"state",state},{"waiting",now},{"login",login}}});
                first=now;Render();
                if(agents.Of("claude").State!=state || buttons.Children.Count!=(state=="ready" && now?2:1))return false;
            }
            first=false;
            return !win.IsVisible && !Shown;
        }
    }
}
