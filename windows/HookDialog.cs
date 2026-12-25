using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Forms.Integration;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using Row=System.Collections.Generic.Dictionary<string,object>;

namespace Pinbase {
    // One order from Pinbase that adds or changes a hook on this PC. Nothing is written before a yes in here.
    // Closing means later: the order keeps its row in the tray menu and nothing is sent.
    sealed class HookDialog:IDisposable {
        const string Green="#146C37",Red="#A62B2B",Amber="#885207",Ink=HooksDialog.Ink,Muted=HooksDialog.Muted;
        const string Shield="M12,2L20,5V11Q20,18 12,22Q4,18 4,11V5Z";
        static readonly FontFamily Mono=new FontFamily("Cascadia Mono, Consolas");
        readonly Func<string,string,string> T;
        readonly Action<string,string> send;
        readonly Window win;
        readonly StackPanel body=new StackPanel{Margin=new Thickness(24,20,24,22)};
        readonly DockPanel buttons=new DockPanel{LastChildFill=false};
        readonly ScrollViewer scroll;
        readonly StackPanel footer=new StackPanel();
        readonly TextBlock hint;
        TextBlock heading;
        // The button that says yes. It waits until the whole question was in view.
        Button confirm;
        bool scrolled;
        // Runs while new content is too fresh for a click. Its buttons do nothing until then.
        readonly DispatcherTimer fresh=new DispatcherTimer(DispatcherPriority.Normal){Interval=TimeSpan.FromSeconds(1)};
        // The question that follows a failed result once that is closed
        Row current,again;
        string state;
        bool ended,closing,prepared,refusing;
        public readonly string Id;
        public string Name;
        public Action RemoveRow;
        public bool Shown,Seen;
        // Waits for an answer from the user
        public bool Waiting{get{return state=="ask" && !ended;}}
        // Has nothing more to say once its window is closed
        public bool Over{get{return ended || state=="done" || state=="failed";}}

        public static string ToolName(string tool){return tool=="codex"?"Codex":"Claude Code";}

        public HookDialog(string id,Func<string,string,string> translate,System.Drawing.Icon icon,Action<string,string> action,Action changed){
            Id=id;T=translate;send=action;
            hint=HooksDialog.Text(T("Scrolle bis zum Ende, dann kannst du zustimmen.","Scroll to the end, then you can agree."),13,Ink);
            hint.TextAlignment=TextAlignment.Right;hint.Margin=new Thickness(0,0,0,10);hint.Visibility=Visibility.Collapsed;
            footer.Children.Add(hint);footer.Children.Add(buttons);
            win=HooksDialog.WindowOf(icon,600,body,footer);
            scroll=(ScrollViewer)body.Parent;
            scroll.ScrollChanged+=(s,e)=>Update();
            win.SizeChanged+=(s,e)=>KeepOnScreen();
            fresh.Tick+=(s,e)=>{fresh.Stop();Update();};
            win.PreviewKeyDown+=(s,e)=>{
                if(e.Key==Key.Escape){e.Handled=true;win.Close();}
                else if(Keyboard.Modifiers==ModifierKeys.None)e.Handled=ScrollBy(e.Key);
            };
            win.Closing+=(s,e)=>{
                if(closing)return;
                e.Cancel=true;
                Put();
                // Another window may open now, which has to wait until this one is done closing.
                win.Dispatcher.BeginInvoke(changed);
            };
        }
        public void Open(bool visible){
            Shown=Seen=true;
            Guard();
            if(!visible)return;
            if(!prepared){ElementHost.EnableModelessKeyboardInterop(win);prepared=true;}
            KeepOnScreen();
            win.Show();win.Activate();
            FromTop();
        }
        public void Put(){
            Shown=false;win.Hide();
            if(again==null)return;
            var msg=again;again=null;Seen=false;
            Render(msg);
        }
        // A click that was meant for the window or the button before must not answer this order.
        void Guard(){
            if(!Shown)return;
            fresh.Stop();fresh.Start();
            Update();
        }
        // A command can be longer than the screen. Then its end has to be reached once before a yes.
        bool InView(){
            // The hint takes room that the body gets back without it. All sizes come from the same layout pass,
            // so showing or hiding the hint never changes the answer.
            double room=scroll.ActualHeight+footer.ActualHeight-buttons.ActualHeight;
            // Pinbase Desktop writes the lines of "Let me know" itself. Nothing in them comes from the account.
            if(!win.IsVisible || IsNotice(current) || body.DesiredSize.Height<room+1)return true;
            if(scroll.ScrollableHeight>=1 && scroll.VerticalOffset>scroll.ScrollableHeight-1)scrolled=true;
            return scrolled;
        }
        void Update(){
            bool all=confirm==null || InView();
            foreach(var button in buttons.Children.OfType<Button>())button.IsEnabled=!fresh.IsEnabled && (all || button!=confirm);
            hint.Visibility=all?Visibility.Collapsed:Visibility.Visible;
            // Read aloud together with the heading, which has the focus first
            AutomationProperties.SetHelpText(heading,all?"":hint.Text);
        }
        // New content starts at its top and has to be read again.
        void FromTop(){
            if(!win.IsVisible)return;
            scroll.ScrollToTop();win.UpdateLayout();
            scrolled=false;
            Update();
            heading.Focus();
        }
        // The keys scroll wherever the focus is. A text box would only move its hidden caret.
        bool ScrollBy(Key key){
            switch(key){
                case Key.Down:scroll.LineDown();return true;
                case Key.Up:scroll.LineUp();return true;
                case Key.PageDown:scroll.PageDown();return true;
                case Key.PageUp:scroll.PageUp();return true;
                case Key.End:scroll.ScrollToEnd();return true;
                case Key.Home:scroll.ScrollToTop();return true;
                default:return false;
            }
        }
        // As much as possible is visible, and the buttons never leave the screen the window is on.
        void KeepOnScreen(){
            var source=PresentationSource.FromVisual(win);
            if(source==null){win.MaxHeight=SystemParameters.WorkArea.Height-32;return;}
            var area=System.Windows.Forms.Screen.FromHandle(new System.Windows.Interop.WindowInteropHelper(win).Handle).WorkingArea;
            var toUnits=source.CompositionTarget.TransformFromDevice;
            double top=toUnits.Transform(new Point(0,area.Top)).Y,end=toUnits.Transform(new Point(0,area.Bottom)).Y,foot=win.Top+win.ActualHeight;
            win.MaxHeight=end-top-32;
            if(foot>end)win.Top=Math.Max(top,end-win.ActualHeight);
            else if(win.Top<top && foot>top)win.Top=top;
        }
        // The order is no longer open in Pinbase, or its answer has arrived there.
        public void End(){
            ended=true;again=null;
            if(!refusing && state!="failed")Put();
        }
        public void Dispose(){closing=true;fresh.Stop();win.Close();}

        // The window can open while the user is typing elsewhere, so the heading gets the focus and no button takes that input.
        TextBlock Title(string text){
            heading=HooksDialog.Text(text,21,Ink,true);
            heading.Focusable=true;heading.FocusVisualStyle=null;
            return heading;
        }
        TextBlock Add(string text,double top,double size=14,string color=Ink,bool bold=false){
            var line=HooksDialog.Text(text,size,color,bold);
            line.Margin=new Thickness(0,top,0,0);
            body.Children.Add(line);
            return line;
        }
        void Warn(string text){
            var row=new DockPanel();
            row.Children.Add(new Viewbox{Width=18,Height=18,Margin=new Thickness(0,1,11,0),VerticalAlignment=VerticalAlignment.Top,Child=new Canvas{Width=24,Height=24,
                Children={new System.Windows.Shapes.Path{Data=Geometry.Parse("M10.4,4Q12,1 13.6,4L22,18.5Q23,21 20.4,21H3.6Q1,21 2,18.5Z M12,9V14 M12,17.3V17.4"),
                    Stroke=HooksDialog.ColorOf(Amber),StrokeThickness=2,StrokeStartLineCap=PenLineCap.Round,StrokeEndLineCap=PenLineCap.Round}}}});
            row.Children.Add(HooksDialog.Text(text,14,Ink));
            body.Children.Add(new Border{Child=row,Background=HooksDialog.ColorOf("#FFF1DE"),CornerRadius=new CornerRadius(10),Padding=new Thickness(15,11,15,11),Margin=new Thickness(0,16,0,0)});
        }
        void Boxed(Panel rows,double top){
            var box=HooksDialog.Box(rows);
            box.Margin=new Thickness(0,top,0,0);
            body.Children.Add(box);
        }
        void Fact(Panel rows,string label,string text){
            if(rows.Children.Count>0)rows.Children.Add(HooksDialog.Divider());
            var row=new DockPanel{Margin=new Thickness(15,9,15,10)};
            var name=HooksDialog.Text(label,14,Muted);
            name.Width=130;name.VerticalAlignment=VerticalAlignment.Top;
            row.Children.Add(name);
            var value=HooksDialog.Text(text,14,Ink);
            value.FontWeight=FontWeights.Medium;
            row.Children.Add(value);
            rows.Children.Add(row);
        }
        void Command(string text,string tool){
            var box=new TextBox{Text=Visible(text).Replace("\n","\n\n"),IsReadOnly=true,TextWrapping=TextWrapping.Wrap,BorderThickness=new Thickness(0),Background=Brushes.Transparent,
                Foreground=HooksDialog.ColorOf(Ink),FontFamily=Mono,FontSize=13,Padding=new Thickness(11,9,11,9)};
            AutomationProperties.SetName(box,T("Das wird ausgeführt","This is what runs")+(tool==null?"":" · "+tool));
            var frame=HooksDialog.Box(box);
            frame.Background=HooksDialog.ColorOf("#F5F6FC");frame.Padding=new Thickness(0,2,3,2);
            frame.Margin=new Thickness(0,tool==null?8:5,0,0);
            body.Children.Add(frame);
        }
        // Windows draws some letters of rare scripts as nothing. Those stand here with their number,
        // so that no other file or argument can look like the one shown.
        static string Visible(string text){
            var shown=new System.Text.StringBuilder();
            for(int i=0;i<text.Length;i++){
                bool pair=i<text.Length-1 && Char.IsSurrogatePair(text[i],text[i+1]);
                string one=text.Substring(i,pair?2:1);
                int code=pair?Char.ConvertToUtf32(text,i):text[i];
                if(pair)i++;
                shown.Append(code<0x7F || (code>=0x300 && code<0x370) || Draws(one)?one:"‹U+"+code.ToString("X4")+"›");
            }
            return shown.ToString();
        }
        static bool Draws(string one){
#pragma warning disable 618
            var drawn=new FormattedText(one,System.Globalization.CultureInfo.InvariantCulture,FlowDirection.LeftToRight,
                new Typeface(Mono,FontStyles.Normal,FontWeights.Normal,FontStretches.Normal),13,Brushes.Black);
#pragma warning restore 618
            return drawn.WidthIncludingTrailingWhitespace>0 && !drawn.BuildGeometry(new Point()).IsEmpty();
        }
        // One line of a comparison. The sign tells the same as the color.
        void Line(Grid grid,string sign,string label,string text){
            string color=sign=="-"?"#8B1D1D":sign=="+"?"#11542B":Ink;
            int at=grid.RowDefinitions.Count;
            grid.RowDefinitions.Add(new RowDefinition{Height=GridLength.Auto});
            var fill=new Border{Background=sign=="-"?HooksDialog.ColorOf("#FCE4E4"):sign=="+"?HooksDialog.ColorOf("#E0F5E6"):Brushes.Transparent};
            Grid.SetRow(fill,at);Grid.SetColumnSpan(fill,3);grid.Children.Add(fill);
            string[] cells={sign,label,Visible(text)};
            for(int i=0;i<3;i++){
                var cell=HooksDialog.Text(cells[i],13,color);
                cell.FontFamily=Mono;cell.VerticalAlignment=VerticalAlignment.Top;
                cell.Margin=i==0?new Thickness(14,3,8,3):new Thickness(0,3,14,3);
                if(i==0)AutomationProperties.SetName(cell,sign=="-"?T("Bisher","Before"):sign=="+"?T("Neu","New"):T("Unverändert","Unchanged"));
                Grid.SetRow(cell,at);Grid.SetColumn(cell,i);grid.Children.Add(cell);
            }
        }
        void Compare(Grid grid,string label,string before,string after){
            if(before==after){if(after!=null)Line(grid," ",label,after);return;}
            if(before!=null)Line(grid,"-",label,before);
            if(after!=null)Line(grid,"+",label,after);
        }
        Button ButtonFor(string label,bool primary,Action click){
            // No default button: Enter must never confirm or decline an order.
            var button=HooksDialog.ButtonOf(label,primary,()=>{if(!fresh.IsEnabled)click();});
            button.IsDefault=button.IsCancel=false;
            DockPanel.SetDock(button,Dock.Right);
            buttons.Children.Add(button);
            return button;
        }

        static string Value(Row row,string key){object v;return row.TryGetValue(key,out v)?v as string:null;}
        static bool Flag(Row row,string key){object v;return row.TryGetValue(key,out v) && v is bool && (bool)v;}
        static List<string> Moments(Row definition){return ((IEnumerable)definition["moments"]).Cast<string>().ToList();}
        // Only the ready-made hook that gives notice starts at two moments.
        static bool IsNotice(Row msg){return Moments(msg).Count==2;}
        string When(Row definition){
            var at=Moments(definition);
            string filter=Value(definition,"filter");
            if(at.Count!=1)return T("Wenn der Agent geantwortet hat oder auf dein Ja wartet","When the agent has answered or waits for your yes");
            switch(at[0]){
                case "start":return T("Wenn ein Chat startet oder ein langer Chat gekürzt wird","When a chat starts or a long chat is shortened");
                case "prompt":return T("Jedes Mal, wenn du schreibst","Every time you write");
                case "before":return filter=="command"?T("Bevor der Agent einen Befehl ausführt","Before the agent runs a command"):
                    filter=="edit"?T("Bevor der Agent eine Datei ändert","Before the agent changes a file"):T("Bevor der Agent etwas tut","Before the agent does something");
                case "permission":return T("Wenn der Agent auf dein Ja wartet","When the agent waits for your yes");
                case "activity":return filter=="command"?T("Nach jedem Befehl des Agenten","After every command of the agent"):
                    filter=="edit"?T("Nach jeder Dateiänderung des Agenten","After every file change by the agent"):T("Jedes Mal, wenn der Agent etwas getan hat","Every time the agent has done something");
                default:return T("Wenn der Agent geantwortet hat","When the agent has answered");
            }
        }
        string Reason(string reason,string tool){
            switch(reason){
                case "missing":return String.Format(T("{0} wurde auf diesem PC nicht gefunden.","{0} was not found on this PC."),tool);
                case "damaged":return String.Format(T("Die Einstellungen von {0} kann Pinbase nicht sicher ändern.","Pinbase can’t safely change the settings of {0}."),tool);
                case "changed":case "locked":return T("Die Datei war gerade in Gebrauch.","The file was in use.");
                case "edited":return T("Der Hook wurde hier von Hand geändert.","The hook was changed by hand here.");
                case "exists":return T("Diesen Hook gibt es hier schon.","This hook already exists here.");
                case "program":return T("Das Programm wurde nicht gefunden oder lässt sich so nicht starten.","The program was not found or can’t be started this way.");
                default:return T("Das hat nicht geklappt. Prüfe den Stand in Pinbase.","That didn’t work. Check the state in Pinbase.");
            }
        }
        // Codex starts a new or changed hook only with its own permission. It may already have one for exactly this hook.
        static bool AsksAgain(Row target,bool sameWhen){
            string after=Value(target,"after");
            return Value(target,"tool")=="codex" && Value(target,"reason")==null && after!=null && !Flag(target,"off") && !(sameWhen && after==Value(target,"before"));
        }
        // What happens or happened to one app
        string Outcome(Row target,bool sameWhen){
            bool over=state=="done"||state=="failed";
            string tool=ToolName(Value(target,"tool")),reason=Value(target,"reason"),after=Value(target,"after");
            if(reason!=null)return (over?"":T("Bleibt, wie es ist. ","Stays as it is. "))+Reason(reason,tool);
            if(after==null)return over?T("Entfernt","Removed"):T("Wird dort entfernt","Will be removed there");
            if(Flag(target,"off"))return over?T("Gespeichert. Der Hook bleibt dort ausgeschaltet.","Saved. The hook stays turned off there."):
                T("Der Hook bleibt dort ausgeschaltet.","The hook stays turned off there.");
            if(sameWhen && after==Value(target,"before"))return T("Unverändert","Unchanged");
            if(!AsksAgain(target,sameWhen))return over?T("Eingetragen","Added"):T("Gilt sofort","Takes effect right away");
            return over?T("Eingetragen. Der Hook startet dort erst, wenn er auch in Codex erlaubt ist. Das prüfst du dort in den Einstellungen unter „Hooks“, im Terminal mit /hooks. Eine frühere Erlaubnis für genau diesen Hook gilt weiter.",
                          "Added. The hook only starts there once it is also allowed in Codex. You can check this in its settings under “Hooks”, or in a terminal with /hooks. An earlier permission for exactly this hook still applies."):
                T("Startet erst, wenn er auch in Codex erlaubt ist. Eine frühere Erlaubnis für genau diesen Hook gilt weiter.",
                  "Starts only once it is also allowed in Codex. An earlier permission for exactly this hook still applies.");
        }
        static string Short(string file){
            string home=Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            return home!="" && file.StartsWith(home+"\\",StringComparison.OrdinalIgnoreCase)?"~"+file.Substring(home.Length):file;
        }
        void Targets(List<Row> targets,bool sameWhen,bool count,double top){
            var rows=new StackPanel();
            foreach(var target in targets){
                if(rows.Children.Count>0)rows.Children.Add(HooksDialog.Divider());
                string tool=Value(target,"tool"),file=Value(target,"file"),after=Value(target,"after");
                bool bad=Value(target,"reason")!=null;
                var row=new DockPanel{Margin=new Thickness(15,11,15,12)};
                var mark=McpDialog.ToolMark(tool=="codex");
                mark.VerticalAlignment=VerticalAlignment.Top;
                row.Children.Add(mark);
                if(count && !bad && after!=null){
                    int n=after.Split('\n').Length;
                    var added=HooksDialog.Text(n==1?T("1 Eintrag dazu","Adds 1 entry"):String.Format(T("{0} Einträge dazu","Adds {0} entries"),n),13,Muted);
                    added.Margin=new Thickness(12,1,0,0);added.VerticalAlignment=VerticalAlignment.Top;
                    DockPanel.SetDock(added,Dock.Right);row.Children.Add(added);
                }
                var lines=new StackPanel();
                lines.Children.Add(HooksDialog.Text(ToolName(tool),14,Ink,true));
                if(file!=null){
                    var path=HooksDialog.Text(Short(file),12.5,Muted);
                    path.FontFamily=Mono;path.ToolTip=file;
                    lines.Children.Add(path);
                }
                lines.Children.Add(HooksDialog.Text(Outcome(target,sameWhen),13,bad?Amber:!Flag(target,"ok")?Muted:AsksAgain(target,sameWhen)?Ink:Green));
                row.Children.Add(lines);
                rows.Children.Add(row);
            }
            Boxed(rows,top);
        }
        string Places(IEnumerable<Row> targets){
            return String.Join(T(" und "," and "),targets.Where(t=>Value(t,"after")!=null && Value(t,"reason")==null).Select(t=>ToolName(Value(t,"tool"))));
        }

        public void Render(Row msg){
            // An answer is final here. What still arrives for the order until its end is out of date.
            if(state=="denied" || refusing || ended)return;
            // Nobody may find a question where the result was a moment ago.
            if(state=="failed" && Shown && Value(msg,"state")=="ask"){again=msg;return;}
            bool retry=state=="failed";
            current=msg;state=Value(msg,"state");
            bool change=Flag(msg,"change"),notice=IsNotice(msg),ask=state=="ask";
            Name=notice?T("Bescheid geben","Let me know"):Value(msg,"name")??T("Befehl","Command");
            Clear();
            var targets=((IEnumerable)msg["targets"]).Cast<Row>().ToList();
            var before=change?msg["before"] as Row:null;
            string when=When(msg),old=before==null?null:When(before);

            string title=ask?(change?T("Änderung übernehmen?","Apply this change?"):T("Hook einrichten?","Set up this hook?")):
                state=="writing"?(change?T("Änderung wird übernommen …","Applying the change…"):T("Hook wird eingerichtet …","Setting up the hook…")):
                state=="done"?(change?T("Änderung übernommen","Change applied"):T("Hook eingerichtet","Hook set up")):
                targets.Any(t=>Flag(t,"ok"))?T("Nur teilweise geklappt","Only partly done"):
                change?T("Änderung nicht übernommen","Change not applied"):T("Hook nicht eingerichtet","Hook not set up");
            body.Children.Add(HooksDialog.Heading(Shield,T("Aus deinem Pinbase-Konto","From your Pinbase account"),Title(title)));
            if(ask && Flag(msg,"stale"))Warn(T("Die Datei wurde inzwischen geändert. Prüfe noch einmal.","The file has changed in the meantime. Please check again."));
            else if(ask && retry)Warn(T("Das hat gerade nicht geklappt. Versuche es noch einmal.","That didn’t work just now. Please try again."));

            if(!ask){
                Add(String.Format(T("„{0}“ auf {1}","“{0}” on {1}"),Name,Environment.MachineName),14,14,Muted);
                if(state!="writing"){
                    Targets(targets,when==old,false,14);
                    ButtonFor(T("Fertig","Done"),true,win.Close);
                }else ButtonFor(T("Schließen","Close"),false,win.Close);
            }else{
                if(change){
                    Add(String.Format(T("„{0}“ läuft automatisch mit deinen Rechten auf diesem PC.","“{0}” runs automatically with your rights on this PC."),Name),15,14,Muted);
                    var grid=new Grid{Margin=new Thickness(0,10,0,10)};
                    grid.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto});
                    grid.ColumnDefinitions.Add(new ColumnDefinition{Width=GridLength.Auto});
                    grid.ColumnDefinitions.Add(new ColumnDefinition());
                    Compare(grid,T("Wann","When"),old,when);
                    foreach(var t in targets){
                        string kept=Value(t,"before");
                        Compare(grid,ToolName(Value(t,"tool")),kept,Value(t,"reason")==null?Value(t,"after"):kept);
                    }
                    var box=HooksDialog.Box(grid);
                    box.Background=HooksDialog.ColorOf("#F5F6FC");box.Margin=new Thickness(0,13,0,0);
                    body.Children.Add(box);
                    Targets(targets,when==old,false,16);
                }else{
                    Warn(T("Läuft künftig automatisch mit deinen Rechten auf diesem PC.","Will run automatically with your rights on this PC."));
                    var facts=new StackPanel();
                    Fact(facts,T("Name in Pinbase","Name in Pinbase"),Name);
                    Fact(facts,T("Wann","When"),when);
                    Fact(facts,T("Was","What"),notice?T("Zeigt eine Meldung, solange Pinbase Desktop geöffnet ist. Der Chat wird nicht gelesen.","Shows a message while Pinbase Desktop is open. The chat is not read."):
                        T("Startet ein Programm. Was es ausgibt, auch Fehler, kann der Agent lesen.","Starts a program. The agent can read what it outputs, including errors."));
                    Fact(facts,T("Wo","Where"),String.Format(T("Auf diesem PC ({0}), in {1}","On this PC ({0}), in {1}"),Environment.MachineName,Places(targets)));
                    Fact(facts,T("Projekte","Projects"),T("Alle","All"));
                    Boxed(facts,16);
                    Add(T("Das wird ausgeführt","This is what runs"),18,14.5,Ink,true);
                    var runs=targets.Where(t=>Value(t,"after")!=null).ToList();
                    if(runs.Select(t=>Value(t,"after")).Distinct().Count()==1)Command(Value(runs[0],"after"),null);
                    else foreach(var t in runs){
                        Add(ToolName(Value(t,"tool")),8,13,Muted);
                        Command(Value(t,"after"),ToolName(Value(t,"tool")));
                    }
                    Add(T("Das wird geändert","This is what changes"),18,14.5,Ink,true);
                    Targets(targets,false,true,8);
                }
                string hash=Value(msg,"hash");
                confirm=ButtonFor(change?T("Übernehmen","Apply"):T("Einrichten","Set up"),true,()=>{
                    if(!InView())return;
                    send("hookAllow",hash);
                    Working();
                });
                ButtonFor(T("Ablehnen","Decline"),false,()=>{
                    send("hookDeny",null);
                    state="denied";
                    win.Close();
                });
                NotMe();
            }
            Guard();
            FromTop();
        }
        void Clear(){body.Children.Clear();buttons.Children.Clear();confirm=null;}
        // The app confirms this state or asks again. Until then nobody can answer twice.
        void Working(){
            var msg=new Row(current);
            msg["state"]="writing";
            Render(msg);
        }
        void NotMe(){
            var button=HooksDialog.ButtonOf(T("Das war ich nicht","That wasn’t me"),false,()=>{
                if(fresh.IsEnabled)return;
                refusing=true;state="refusing";
                Explain(T("Wird ausgeschaltet …","Turning off…"),T("Pinbase Desktop schaltet das Annehmen von Hooks auf diesem PC aus.","Pinbase Desktop is turning off accepting hooks on this PC."),null);
                send("hookNotMe",null);
            });
            button.IsCancel=false;
            button.Foreground=HooksDialog.ColorOf(Red);
            button.Background=button.BorderBrush=Brushes.Transparent;
            button.Margin=new Thickness(-14,0,0,0);
            DockPanel.SetDock(button,Dock.Left);
            buttons.Children.Add(button);
        }

        void Explain(string title,string text,string more){
            Clear();
            body.Children.Add(HooksDialog.Heading(Shield,Environment.MachineName,Title(title)));
            Add(text,16);
            if(more!=null)Add(more,8,14,Muted);
            ButtonFor(state=="refusing"?T("Schließen","Close"):T("Fertig","Done"),state!="refusing",win.Close);
            Guard();
            FromTop();
        }
        // The worker has switched off. Saved: that also holds after a restart. Tells whether the user sees it here.
        public bool Refused(bool saved){
            if(!refusing || state=="refused")return false;
            state=saved?"refused":"unsaved";
            string account=T("Prüfe, wer Zugang zu deinem Pinbase-Konto hat.","Check who has access to your Pinbase account.");
            if(saved)Explain(T("Es wurde nichts geändert","Nothing was changed"),
                T("Dieser PC nimmt jetzt keine Hooks aus Pinbase mehr an. ","This PC no longer accepts hooks from Pinbase. ")+account,
                HooksDialog.StillRunning(T)+" "+T("Wieder einschalten kannst du es im Infobereich unter „Hooks anzeigen“.","You can turn it back on in the system tray under “Show hooks”."));
            else Explain(T("Noch nicht dauerhaft ausgeschaltet","Not turned off permanently yet"),
                T("Gerade nimmt dieser PC keine Hooks aus Pinbase an. Das ließ sich aber nicht speichern und gilt nur, bis Pinbase Desktop beendet wird. Pinbase Desktop versucht es weiter.",
                  "This PC is not accepting hooks from Pinbase right now. That could not be saved, so it only lasts until Pinbase Desktop is closed. Pinbase Desktop keeps trying."),HooksDialog.StillRunning(T)+" "+account);
            return Shown;
        }

        // Draws every kind of order once, without showing a window.
        public bool Check(){
            Func<string,string,string,Row> target=(tool,was,next)=>new Row{{"tool",tool},{"file","C:\\Test\\hooks.json"},{"before",was},{"after",next},{"ok",null},{"reason",null}};
            Func<string,Row,string[],Row[],Row> message=(name,was,at,list)=>new Row{{"id",Id},{"change",was!=null},{"name",name},{"moments",at},{"filter","any"},
                {"state","ask"},{"stale",false},{"hash","a"},{"before",was},{"targets",list}};
            var both=new[]{"permission","done"};
            Render(message(null,null,both,new[]{target("claude",null,"a\nb"),target("codex",null,"c\nd")}));
            if(!Waiting || Over || buttons.Children.Count!=3)return false;
            var stale=message("check.mjs",new Row{{"moments",new[]{"done"}},{"filter","any"}},new[]{"activity"},new[]{target("claude","a","b"),target("codex","a",null)});
            stale["stale"]=true;
            Render(stale);
            if(!Waiting || buttons.Children.Count!=3 || Name!="check.mjs")return false;
            foreach(var button in buttons.Children.OfType<Button>())if(button.IsDefault || button.IsCancel)return false;
            Working();
            if(Waiting || Over || buttons.Children.Count!=1)return false;
            var failed=new Row(stale);failed["state"]="failed";
            foreach(string reason in new[]{"missing","damaged","changed","edited","locked","exists","program","interrupted","failed"}){
                var bad=target("codex","a","b");bad["reason"]=reason;bad["ok"]=false;
                failed["targets"]=new[]{bad};
                Render(failed);
            }
            if(!Over)return false;
            var done=new Row(stale);done["state"]="done";
            Render(done);
            return Over && !Waiting && !Shown && !win.IsVisible;
        }
    }
}
