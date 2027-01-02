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
        // The step of the setup, and whether Claude Code may read and write messages without asking
        readonly Action<string,bool> configure;
        readonly Func<bool> managed;
        string setup;
        bool folders;
        // What the settings of Claude Code say, and the choice for a new setup
        bool messages,quiet=true;
        CheckBox asks;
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
        internal AgentsDialog(Func<string,string,string> translate,System.Drawing.Icon icon,Agents list,Action check,Action computers,Action changed,
            Action<string,bool> configure=null,Func<bool> managed=null) {
            T=translate;agents=list;this.check=check;this.computers=computers;this.changed=changed;
            this.configure=configure;this.managed=managed;
            win=HooksDialog.WindowOf(icon,600,body,buttons);
            win.SizeChanged+=(s,e)=>Ui.KeepOnScreen(win);
            win.PreviewKeyDown+=(s,e)=>{if(e.Key==Key.Escape){e.Handled=true;win.Close();}};
            again.Tick+=(s,e)=>check();
            win.Closing+=(s,e)=>{
                again.Stop();
                if(closing)return;
                e.Cancel=true;
                if(setup=="saving")return;
                if(setup!=null) {configure("cancel",false);setup=null;}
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
            if(agent.Tool=="claude" && configure!=null) {
                bool exists=managed!=null && managed();
                if(agent.Ready || exists) {
                    string label=exists?T("Pinbase-Zugang verwalten","Manage Pinbase access"):T("Pinbase einrichten","Set up Pinbase");
                    var link=Ui.Link(label,"Claude Code · "+label,()=>BeginSetup("inspect"));
                    link.HorizontalAlignment=HorizontalAlignment.Left;link.Margin=new Thickness(-7,1,0,-6);
                    lines.Children.Add(link);
                }
            }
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
        internal bool AwaitingBrowser {get{return Shown && setup=="waiting";}}
        void BeginSetup(string step) {
            setup=step=="install"?"waiting":step=="remove"?"saving":"checking";
            if(step=="inspect")quiet=true;
            Render();
            configure(step,step=="install" && quiet);
        }
        internal void SetupState(string state,bool allowed,bool unasked=false) {
            if(setup==null)return;
            bool again=asks!=null && asks.IsKeyboardFocusWithin;
            setup=state;folders=allowed;messages=unasked;
            // The worker has looked again, so the choice shows what is really set.
            drawn=null;
            Render();
            if(again && asks!=null)asks.Focus();
        }
        void Back() {
            if(setup=="waiting" || setup=="checking" || setup=="preview" || setup=="managed" || setup=="incomplete" || setup=="outdated")configure("cancel",false);
            setup=null;Render();
        }
        string Reason() {
            switch(setup) {
                case "conflict":return T("Es gibt bereits einen Pinbase-Zugang oder Hooks. Prüfe /mcp und /hooks in Claude Code. Deine Einrichtung bleibt erhalten.","Pinbase access or hooks already exist. Check /mcp and /hooks in Claude Code. Your setup is unchanged.");
                case "changed":return T("Einstellungen wurden zwischenzeitlich geändert. Öffne die Einrichtung erneut.","Settings changed. Open setup again to review them.");
                case "locked":return T("Claude Code kann die Einstellungen gerade nicht speichern. Schließe Claude Code und versuche es erneut.","Settings are locked. Close Claude Code and try again.");
                case "disabled":return T("Hooks sind in Claude Code gesperrt. Prüfe die Einstellungen.","Hooks are disabled in Claude Code. Check your settings.");
                case "damaged":case "profile":return T("Prüfe dein Claude-Profil und die Einstellungen. Pinbase kann sie nicht sicher ändern.","Check your Claude profile and settings. Pinbase cannot safely update them.");
                case "missing":return T("Installiere Claude Code und melde dich dort an.","Install Claude Code and sign in first.");
                case "timeout":case "expired":return T("Die Anmeldung ist abgelaufen. Starte die Einrichtung erneut.","Sign-in expired. Start setup again.");
                case "denied":case "cancelled":return T("Keine Freigabe erteilt. Deine Einstellungen bleiben erhalten.","Access was not granted. Your settings are unchanged.");
                case "project":return T("Wähle im Browser dasselbe Konto und mindestens ein Projekt mit freigegebenem Ordner.","Choose the same account and at least one project with an approved folder.");
                case "revoke":return T("Der Widerruf ist nicht bestätigt. Sperre den Zugang in Pinbase unter Agentensysteme.","Revocation could not be confirmed. Revoke access under Agent systems in Pinbase.");
                case "partial":return T("Prüfe /mcp und /hooks in Claude Code. Entferne unvollständige Einträge über „Pinbase-Zugang verwalten“.","Check /mcp and /hooks in Claude Code. Use Manage Pinbase access to remove incomplete entries.");
                default:return T("Prüfe die Internetverbindung und die Claude-Einstellungen. Versuche es erneut.","Check your connection and Claude settings, then try again.");
            }
        }
        void SetupPage() {
            const string app="Claude Code";
            if(setup=="preview") {
                Head(Ui.Terminal,app,T("Pinbase einrichten","Set up Pinbase"));
                Add(T("Wähle im Browser, auf welche Projekte Claude Code zugreifen darf.","Choose which projects Claude Code can access in your browser."),18,14);
                Add(T("Desktop ergänzt in deinem Claude-Profil den Pinbase-Zugang und Hooks. Sie laden beim ersten Beitrag die Projektregeln, melden den letzten Kontakt und wecken einen offenen Chat, wenn er in der Abstimmung gefragt ist. Deine Ordnerrechte bleiben gleich.",
                    "Desktop adds Pinbase access and hooks to your Claude profile. They load project rules on your first message, report the last contact and wake an open chat when it is asked in Coordination. Folder permissions stay the same."),12);
                FolderHint();
                // What is allowed already stays so, whatever is chosen here.
                if(!messages)Messages(quiet);
                buttons.Children.Add(Ui.ButtonOf(T("Abbrechen","Cancel"),false,Dock.Left,Back));
                buttons.Children.Add(Ui.ButtonOf(T("Im Browser freigeben","Approve in browser"),true,Dock.Right,()=>BeginSetup("install"),true));
            } else if(setup=="managed" || setup=="incomplete" || setup=="outdated") {
                bool ok=setup=="managed";
                Head(ok?Ui.Done:Ui.Warning,app,ok?T("Pinbase ist eingerichtet","Pinbase is set up"):T("Einrichtung prüfen","Check setup"));
                if(setup=="outdated")Add(T("Die Dateien von Pinbase für Claude Code wurden geändert. Desktop aktualisiert sie deshalb nicht. Entferne den Zugang und richte ihn neu ein.",
                    "The Pinbase files for Claude Code were changed, so Desktop does not update them. Remove the access and set it up again."),18,14);
                FolderHint();
                if(ok)Messages(messages);
                Add(T("Beim Entfernen widerruft Desktop diesen Zugang und entfernt nur die eigenen, unveränderten Einträge. Deine Chats bleiben erhalten.",
                    "Removing revokes this access and removes only unchanged Desktop entries. Your chats stay available."),14);
                buttons.Children.Add(Ui.ButtonOf(T("Zurück","Back"),false,Dock.Left,Back));
                buttons.Children.Add(Ui.ButtonOf(T("Zugang und Hooks entfernen","Remove access and hooks"),false,Dock.Right,()=>BeginSetup("remove")));
            } else if(setup=="checking" || setup=="waiting" || setup=="saving") {
                Head(Ui.Terminal,app,T("Pinbase-Zugang","Pinbase access"));
                var wait=Ui.Spinner(setup=="checking"?T("Einstellungen prüfen …","Checking settings…"):setup=="saving"?
                    T("Zugang und Hooks entfernen …","Removing access and hooks…"):T("Bestätige die Freigabe im Browser.","Approve access in your browser."));
                wait.Margin=new Thickness(0,18,0,0);body.Children.Add(wait);
                if(setup!="saving")buttons.Children.Add(Ui.ButtonOf(T("Abbrechen","Cancel"),false,Dock.Left,Back));
            } else {
                bool added=setup=="installed",removed=setup=="removed" || setup=="retained";
                Head(added || removed?Ui.Done:Ui.Warning,app,added?T("Pinbase ist eingerichtet","Pinbase is set up"):removed?
                    T("Zugang entfernt","Access removed"):T("Einrichtung nicht abgeschlossen","Setup not completed"));
                if(added) {
                    if(!folders)Add(T("Gib zuerst einen Projektordner für Claude Code frei.","First, approve a project folder for Claude Code."),18,14);
                    Add(T("Öffne in einem freigegebenen Ordner einen neuen Chat in Claude Code. Deine erste Nachricht lädt die Projektregeln.","Start a new Claude Code chat in an approved folder. Your first message loads the project rules."),folders?18:12,14);
                } else if(removed)Add(setup=="removed"?T("Öffne Claude Code erneut. Deine Chats bleiben erhalten.","Restart Claude Code. Your chats stay available."):
                    T("Geänderte Einträge bleiben erhalten. Prüfe /mcp und /hooks in Claude Code.","Edited entries were kept. Check /mcp and /hooks in Claude Code."),18,14);
                else Add(Reason(),18,14);
                buttons.Children.Add(Ui.ButtonOf(T("Zurück","Back"),false,Dock.Left,Back));
                if(added && !folders)buttons.Children.Add(Ui.ButtonOf(T("Ordner auswählen","Choose folder"),true,Dock.Right,()=>{win.Close();computers();}));
            }
        }
        // Before the setup this is only a choice. Later it changes the settings of Claude Code at once.
        void Messages(bool on) {
            asks=Ui.Choice<CheckBox>(T("In der Abstimmung ohne Nachfrage antworten","Reply in Coordination without asking"),
                T("Claude Code darf dort Nachrichten lesen und schreiben. Sonst fragt es dich in offenen Chats vorher.","Claude Code may read and write messages there. Otherwise it asks you first in open chats."),new Thickness(15,13,15,13));
            asks.IsChecked=on;
            RoutedEventHandler change=(s,e)=>{
                bool now=((CheckBox)s).IsChecked==true;
                if(setup=="preview")quiet=now;
                else {body.IsHitTestVisible=false;configure("messages",now);}
            };
            asks.Checked+=change;asks.Unchecked+=change;
            var box=HooksDialog.Box(asks);box.Margin=new Thickness(0,16,0,0);
            body.Children.Add(box);
        }
        void FolderHint() {
            Add(folders?T("Nur in Ordnern, die du auf diesem PC für Claude Code freigegeben hast.","Only in folders you approved for Claude Code on this PC."):
                T("Du brauchst noch einen für Claude Code freigegebenen Projektordner.","You still need to approve a project folder for Claude Code."),14);
        }
        // Checks come in every few seconds. Only a change draws the window anew, so the focus stays where it is.
        internal void Render() {
            if(login!=null && login.State!="login")login=null;
            string state=string.Join("|",agents.Items.Select(a=>a.Tool+a.State+a.Waiting+a.CanSignIn))+first+step+blocked+(login==null?"":login.Tool);
            if(setup!=null)state=setup+folders;
            if(state==drawn)return;
            drawn=state;
            bool focused=body.IsKeyboardFocusWithin || buttons.IsKeyboardFocusWithin;
            body.Children.Clear();buttons.Children.Clear();
            asks=null;body.IsHitTestVisible=true;
            string machine=Environment.MachineName,connected=String.Format(T("{0} ist verbunden","{0} is connected"),machine);
            var ready=agents.Items.Where(a=>a.Ready).ToList();
            var missing=agents.Items.Where(a=>a.State=="missing").ToList();
            if(setup!=null) SetupPage();
            else if(login!=null) {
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
            foreach(bool allowed in new[]{false,true}) {
                setup="checking";
                foreach(string state in new[]{"checking","preview","waiting","installed","managed","incomplete","outdated","saving","removed","changed","denied","conflict","revoke"}) {
                    SetupState(state,allowed,allowed);
                    if((asks!=null)!=(state=="preview" && !allowed || state=="managed") || asks!=null && asks.IsChecked!=(state=="preview" || allowed))return false;
                    bool choice=state=="preview" || state=="managed" || state=="incomplete" || state=="outdated" || (state=="installed" && !allowed);
                    if(buttons.Children.Count!=(choice?2:state=="saving"?0:1))return false;
                }
            }
            setup=null;Render();
            return !win.IsVisible && !Shown;
        }
    }
}
