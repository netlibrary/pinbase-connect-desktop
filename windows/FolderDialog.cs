using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Forms.Integration;
using System.Windows.Input;
using System.Windows.Threading;
using Row=System.Collections.Generic.Dictionary<string,object>;

namespace Pinbase {
    // Decides who may work in one folder, for a request from Pinbase or for a folder that is already allowed.
    // It stays open until the worker has saved the choice. Closing a request declines it.
    sealed class FolderDialog:IDisposable {
        readonly Func<string,string,string> T;
        readonly Agents agents;
        readonly Action<object> send;
        // Lets the user choose a folder. Null without a choice.
        readonly Func<Window,string,string> pick;
        readonly Action computers,changed;
        readonly Window win;
        readonly StackPanel body=new StackPanel{Margin=new Thickness(24,20,24,22)};
        readonly DockPanel buttons=new DockPanel{LastChildFill=false};
        readonly DispatcherTimer deadline=new DispatcherTimer(DispatcherPriority.Normal);
        // Runs while the content is too fresh for a click, which may have been meant for something else.
        readonly DispatcherTimer fresh=new DispatcherTimer(DispatcherPriority.Normal){Interval=TimeSpan.FromSeconds(1)};
        readonly string title,folder,before;
        readonly bool codexBefore,claudeAvailable;
        // Chosen here. A folder that this PC does not know yet counts only once it was picked in here.
        string picked;
        readonly bool picks;
        bool codexOn,claudeOn,edit;
        // ask, end (both are off), saving, error, activate, ended or over
        string state="ask",problem;
        TextBlock heading;
        CheckBox codex,claude;
        RadioButton reads,edits;
        Border rights;
        TextBlock note;
        Button confirm;
        bool closing,prepared;
        public readonly string Id,Request;
        public Action RemoveRow;
        public bool Shown,AutoOpen=true;
        public bool Waiting{get{return state=="ask" || state=="end";}}
        public bool Saving{get{return state=="saving";}}
        public bool Over{get{return state=="over";}}
        public string Name{get{return title;}}
        public string Folder{get{return folder;}}

        // item is a request with an expiry, or the folder as it is saved.
        internal FolderDialog(Func<string,string,string> translate,System.Drawing.Icon icon,Agents list,Row item,bool claudeAvailable,Action<object> send,Func<Window,string,string> pick,Action computers,Action changed) {
            T=translate;agents=list;this.send=send;this.pick=pick;this.computers=computers;this.changed=changed;this.claudeAvailable=claudeAvailable;
            object value;
            Id=(string)item["id"];
            Request=item.TryGetValue("request",out value)?(string)value:null;
            title=FoldersDialog.TitleOf(item);folder=(string)item["folder"];
            if(Request!=null) {
                picks=(bool)item["pick"];
                codexOn=Suggested("codex");claudeOn=claudeAvailable && Suggested("claude");
                double left=Convert.ToInt64(item["expires"])-DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                deadline.Interval=TimeSpan.FromMilliseconds(Math.Max(1,Math.Min(int.MaxValue,left)));
                deadline.Tick+=(s,e)=>{deadline.Stop();Cancel();};
                deadline.Start();
            } else {
                codexBefore=codexOn=FoldersDialog.HasCodex(item);
                before=FoldersDialog.Claude(item);
                claudeOn=before!=null;edit=before=="edit";
            }
            win=HooksDialog.WindowOf(icon,600,body,buttons);
            win.SizeChanged+=(s,e)=>Ui.KeepOnScreen(win);
            win.PreviewKeyDown+=(s,e)=>{if(e.Key==Key.Escape){e.Handled=true;win.Close();}};
            fresh.Tick+=(s,e)=>{fresh.Stop();Update();};
            win.Closing+=(s,e)=>{
                if(closing)return;
                e.Cancel=true;
                if(Waiting && Request!=null)send(new {action="deny",id=Id,request=Request});
                if(!Saving)state="over";
                Put();
                win.Dispatcher.BeginInvoke(changed);
            };
            Render();
        }
        bool Suggested(string tool) {
            var agent=agents.Of(tool);
            return agent==null || !agent.Unusable && agent.State!="login";
        }
        internal void Open(bool visible) {
            Shown=true;AutoOpen=false;
            Guard();
            if(!visible)return;
            if(!prepared){ElementHost.EnableModelessKeyboardInterop(win);prepared=true;}
            Ui.KeepOnScreen(win);
            // Windows can leave a new window behind the browser even after a click on the icon.
            win.Topmost=true;
            try { win.Show();win.Activate(); } finally { win.Topmost=false; }
            heading.Focus();
        }
        // Takes the window away without an answer. A request keeps its row in the tray menu.
        internal void Put() { Shown=false;win.Hide(); }
        public void Dispose() { closing=true;fresh.Stop();deadline.Stop();win.Close(); }

        void Guard() {
            if(!Shown)return;
            fresh.Stop();fresh.Start();
            Update();
        }
        void Update() {
            bool open=!fresh.IsEnabled;
            body.IsHitTestVisible=open;
            foreach(var button in buttons.Children.OfType<Button>())button.IsEnabled=open && !(button==confirm && (Saving || Request!=null && !codexOn && !claudeOn));
            if(codex==null)return;
            Lock(codex,"codex",codexBefore,T("Es gelten deine Einstellungen in Codex.","Your settings in Codex apply."));
            Lock(claude,"claude",before!=null,T("Nimmt hier Aufträge aus Pinbase an.","Accepts tasks from Pinbase here."));
            reads.IsEnabled=edits.IsEnabled=!Saving;
            rights.Visibility=note.Visibility=claudeAvailable && claudeOn?Visibility.Visible:Visibility.Collapsed;
        }
        // An agent that is not here cannot be allowed. One that already is can still be taken away.
        void Lock(CheckBox box,string tool,bool was,string does) {
            var agent=agents.Of(tool);
            bool locked=agent!=null && agent.Unusable && !was;
            if(locked)box.IsChecked=false;
            box.IsEnabled=!locked && !Saving;
            string says=agent==null?does:agent.State=="missing"?T("Auf diesem PC nicht gefunden","Not found on this PC"):agent.State=="old"?T("Version zu alt","Version too old"):
                agent.State=="login"?T("Installiert, noch nicht angemeldet","Installed, not signed in yet"):does;
            ((TextBlock)((StackPanel)box.Content).Children[1]).Text=says;
            AutomationProperties.SetHelpText(box,says);
        }
        internal void AgentsChanged() { Update(); }

        void Clear() { body.Children.Clear();buttons.Children.Clear();confirm=null;codex=claude=null; }
        void Head(string glyph,string context,string text) {
            heading=HooksDialog.Text(text,21,Ui.Ink,true);
            heading.Focusable=true;heading.FocusVisualStyle=null;
            body.Children.Add(HooksDialog.Heading(glyph,context,heading));
        }
        TextBlock Add(string text,double top,double size=14) {
            var line=HooksDialog.Text(text,size,Ui.Muted);
            line.Margin=new Thickness(0,top,0,0);
            body.Children.Add(line);
            return line;
        }
        void ButtonFor(string label,bool primary,Dock side,Action click,bool leavesApp=false) {
            var button=Ui.ButtonOf(label,primary,side,()=>{if(!fresh.IsEnabled)click();},leavesApp);
            buttons.Children.Add(button);
            if(primary)confirm=button;
        }
        void Render() {
            bool focused=body.IsKeyboardFocusWithin || buttons.IsKeyboardFocusWithin;
            Clear();
            if(state=="ask" || state=="saving")Choices();
            else if(state=="end") {
                Head(Ui.Folder,Environment.MachineName,String.Format(T("Freigabe für „{0}“ beenden?","Stop allowing “{0}”?"),title));
                Path();
                Add(T("Hier werden dann keine Aufträge aus Pinbase mehr angenommen. Ein laufender Auftrag wird beendet.","Tasks from Pinbase are then no longer accepted here. A running task is ended."),16);
                ButtonFor(T("Zurück","Back"),false,Dock.Left,()=>Turn("ask"));
                ButtonFor(T("Freigabe beenden","Stop allowing"),true,Dock.Right,Submit);
            } else if(state=="activate") {
                Head(Ui.Done,T("Gespeichert","Saved"),T("In Pinbase einmal „Aktivieren“ wählen","Choose “Enable” once in Pinbase"));
                Path();
                Add(T("Danach kann es in diesem Ordner losgehen.","After that, work can start in this folder."),16);
                ButtonFor(T("Schließen","Close"),false,Dock.Left,win.Close);
                ButtonFor(T("Rechner in Pinbase öffnen","Open computers in Pinbase"),true,Dock.Right,()=>{win.Close();computers();},true);
            } else {
                Head(Ui.Folder,T("Freigabe aus Pinbase","Request from Pinbase"),state=="ended"?T("Anfrage nicht mehr offen","Request no longer open"):T("Nicht freigegeben","Not allowed"));
                Path();
                Add((problem==null?"":problem+" ")+T("Wähle in Pinbase bei Bedarf erneut „Aktivieren“.","Choose “Enable” in Pinbase again if needed."),16);
                ButtonFor(T("Schließen","Close"),false,Dock.Right,win.Close);
            }
            Update();
            if(focused)heading.Focus();
        }
        void Path() {
            var path=Add(picked??folder,18,13);
            path.FontFamily=Ui.Mono;
        }
        void Choices() {
            bool choose=picks && picked==null;
            Head(Ui.Folder,Request!=null?T("Freigabe aus Pinbase","Request from Pinbase"):Environment.MachineName,String.Format(T("Wer darf in „{0}“ arbeiten?","Who can work in “{0}”?"),title));
            if(problem!=null) {
                var warn=Ui.Status(Ui.Warning,problem,Ui.Amber);
                warn.Margin=new Thickness(0,16,0,0);body.Children.Add(warn);
            }
            Path();
            if(choose)Add(T("Wähle genau diesen Ordner einmal auf diesem PC aus.","Choose exactly this folder on this PC once."),6,13);
            var rows=new StackPanel();
            codex=Ui.Choice<CheckBox>("Codex","",new Thickness(15,14,15,14));
            claude=Ui.Choice<CheckBox>("Claude Code","",new Thickness(15,14,15,14));
            codex.IsChecked=codexOn;claude.IsChecked=claudeOn;
            rows.Children.Add(codex);
            var modes=new StackPanel{Margin=new Thickness(30,4,0,6)};
            var ask=HooksDialog.Text(T("Was darf Claude Code hier?","What can Claude Code do here?"),13,Ui.Ink,true);
            ask.Margin=new Thickness(15,10,15,2);modes.Children.Add(ask);
            reads=Ui.Choice<RadioButton>(T("Nur lesen","Read only"),T("Fragen beantworten, Code ansehen, planen.","Answer questions, look at code, plan."),new Thickness(15,9,15,9));
            edits=Ui.Choice<RadioButton>(T("Dateien ändern","Change files"),T("Dateien in diesem Ordner anlegen, ändern und löschen.","Create, change and delete files in this folder."),new Thickness(15,9,15,9));
            reads.IsChecked=!edit;edits.IsChecked=edit;
            modes.Children.Add(reads);modes.Children.Add(edits);
            rights=new Border{Child=modes,Background=HooksDialog.ColorOf(Ui.Surface),BorderBrush=HooksDialog.ColorOf("#E1E6F4"),BorderThickness=new Thickness(0,1,0,0),CornerRadius=new CornerRadius(0,0,9,9)};
            if(claudeAvailable) {
                rows.Children.Add(HooksDialog.Divider());
                rows.Children.Add(claude);
                rows.Children.Add(rights);
            }
            var box=HooksDialog.Box(rows);box.Margin=new Thickness(0,16,0,0);body.Children.Add(box);
            note=Add(T("Bei „Nur lesen“ ändert Claude Code keine Dateien und führt keine Befehle aus. Was du gesperrt hast, bleibt gesperrt.",
                "With “Read only”, Claude Code changes no files and runs no commands. What you have blocked stays blocked."),18,13);
            RoutedEventHandler changes=(s,e)=>{codexOn=codex.IsChecked==true;claudeOn=claude.IsChecked==true;edit=edits.IsChecked==true;Update();};
            foreach(var part in new System.Windows.Controls.Primitives.ToggleButton[]{codex,claude,reads,edits}){part.Checked+=changes;part.Unchecked+=changes;}
            ButtonFor(Saving?T("Schließen","Close"):T("Abbrechen","Cancel"),false,Dock.Left,win.Close);
            ButtonFor(Saving?T("Wird gespeichert …","Saving…"):choose?T("Ordner auswählen …","Choose folder…"):Request!=null?T("Freigeben","Allow"):T("Speichern","Save"),true,Dock.Right,Confirm);
        }
        void Turn(string next) { state=next;Render();Guard(); }
        string Mode{get{return !claudeAvailable?before:claudeOn?edit?"edit":"read":null;}}
        void Confirm() {
            if(state!="ask")return;
            if(picks && picked==null) {
                string chosen=pick(win,folder);
                // The request can run out while the folder is being chosen.
                if(chosen==null || state!="ask")return;
                picked=chosen;
                Turn("ask");
                return;
            }
            if(Request==null && !codexOn && Mode==null){Turn("end");return;}
            if(Request==null && codexOn==codexBefore && Mode==before){win.Close();return;}
            Submit();
        }
        void Submit() {
            bool useCodex=codexOn;
            string mode=Mode;
            problem=null;
            state="saving";
            Render();
            if(Request!=null)send(new {action="allow",id=Id,request=Request,folder=picked,codex=useCodex,claude=mode});
            else send(new {action="folderSave",id=Id,codex=useCodex,claude=mode});
            changed();
        }
        // The worker has saved it. activate: Pinbase needs one more click there before tasks can start.
        internal bool Saved(bool activate) {
            deadline.Stop();
            if(activate && Shown) { Turn("activate");return true; }
            state="over";
            Put();
            changed();
            return !activate;
        }
        // Not saved. A request is used up then, a folder can be tried again. Tells whether the user sees it here.
        internal bool Failed(string text) {
            problem=text;
            deadline.Stop();
            if(!Shown){state="over";changed();return false;}
            Turn(Request!=null?"error":"ask");
            return true;
        }
        // The request has run out or was withdrawn, or the folder is no longer allowed.
        internal void Cancel() {
            if(Saving && Shown && Request!=null){Turn("ended");return;}
            if(!Waiting && !Saving)return;
            state="over";
            Put();
            changed();
        }
        // Draws every state once, without showing a window.
        internal bool Check() {
            if(!Waiting || buttons.Children.Count!=2 || edits.IsChecked==true || reads.IsChecked!=true)return false;
            foreach(string next in new[]{"end","saving","error","activate","ended","ask"}) {
                state=next;Render();
                if(buttons.Children.Count!=(next=="error" || next=="ended"?1:2) || heading.Text=="")return false;
            }
            claude.IsChecked=false;codex.IsChecked=false;
            return Waiting && rights.Visibility!=Visibility.Visible && confirm.IsEnabled==(Request==null) && !win.IsVisible;
        }
    }
}
