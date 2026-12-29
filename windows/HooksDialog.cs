using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Forms.Integration;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using Row=System.Collections.Generic.Dictionary<string,object>;

namespace Pinbase {
    // Lets the user decide on this PC whether Pinbase may read the hooks and send new ones. Off until saved here.
    // Also shows the hooks whose entries were taken out of their files and are kept on this PC. Those need no connection.
    sealed class HooksDialog:IDisposable {
        internal const string Ink="#101E41",Muted="#42516D",Blue="#2B62E6",Line="#C6CFEA";
        const string Xmlns="xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'";
        readonly Window win;
        readonly ToggleButton show,accept;
        readonly TextBlock running;
        bool closing,savedShow,savedAccept,prepared;
        readonly Func<string,string,string> T;
        readonly Action<string,string> answer;
        readonly TextBlock title,keptTitle;
        readonly StackPanel kept=new StackPanel();
        readonly Border keptBox;
        readonly Button later,store;
        // Everything about the two switches. Without a connection there is nothing to switch.
        readonly List<UIElement> switches=new List<UIElement>();
        public bool Connected{get;private set;}
        public bool HasKept{get{return kept.Children.Count>0;}}

        internal static Brush ColorOf(string c){return (Brush)new BrushConverter().ConvertFromString(c);}
        internal static TextBlock Text(string text,double size,string color,bool bold=false){
            return new TextBlock{Text=text,TextWrapping=TextWrapping.Wrap,FontSize=size,LineHeight=size*1.42,
                FontWeight=bold?FontWeights.SemiBold:FontWeights.Normal,Foreground=ColorOf(color),VerticalAlignment=VerticalAlignment.Center};
        }
        internal static string StillRunning(Func<string,string,string> T){
            return T("Schon eingetragene Hooks laufen weiter, bis du sie löschst: in Pinbase, wenn das Annehmen an ist, oder direkt in Claude Code oder Codex.",
                     "Hooks already added keep running until you delete them: in Pinbase when accepting is on, or directly in Claude Code or Codex.");
        }
        static ControlTemplate Template(string type,string content){
            return (ControlTemplate)XamlReader.Parse("<ControlTemplate "+Xmlns+" TargetType='"+type+"'>"+content+"</ControlTemplate>");
        }
        internal static Button ButtonOf(string label,bool primary,Action click){
            var button=new Button{Content=label,MinHeight=38,MinWidth=87,Cursor=System.Windows.Input.Cursors.Hand,
                Margin=new Thickness(8,0,0,0),Padding=new Thickness(14,6,14,6),FontSize=14,FontWeight=FontWeights.SemiBold,
                Foreground=primary?Brushes.White:ColorOf("#2456DC"),Background=primary?ColorOf(Blue):Brushes.White,
                BorderBrush=ColorOf(primary?Blue:"#C6CFEA"),IsDefault=primary,IsCancel=!primary,
                Template=Template("Button","<Border Name='Surface' Background='{TemplateBinding Background}' BorderBrush='{TemplateBinding BorderBrush}' BorderThickness='1' CornerRadius='8' Padding='{TemplateBinding Padding}'><ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/></Border><ControlTemplate.Triggers><Trigger Property='IsMouseOver' Value='True'><Setter TargetName='Surface' Property='Opacity' Value='0.83'/></Trigger><Trigger Property='IsKeyboardFocused' Value='True'><Setter TargetName='Surface' Property='BorderBrush' Value='#101E41'/></Trigger><Trigger Property='IsEnabled' Value='False'><Setter TargetName='Surface' Property='Opacity' Value='0.45'/></Trigger></ControlTemplate.Triggers>")};
            button.Click+=(s,e)=>click();
            return button;
        }

        internal static Border Box(UIElement child){
            return new Border{Child=child,CornerRadius=new CornerRadius(10),BorderBrush=ColorOf(Line),BorderThickness=new Thickness(1)};
        }
        internal static Border Divider(){return new Border{Height=1,Background=ColorOf("#E1E6F4")};}
        internal static DockPanel Heading(string glyph,string context,TextBlock title){
            var heading=new DockPanel();
            heading.Children.Add(new Border{Width=46,Height=46,Padding=new Thickness(12),CornerRadius=new CornerRadius(10),Background=ColorOf("#E1E7FF"),
                Margin=new Thickness(0,0,12,0),VerticalAlignment=VerticalAlignment.Top,
                Child=new System.Windows.Shapes.Path{Data=Geometry.Parse(glyph),Fill=ColorOf(Blue),Stretch=Stretch.Uniform}});
            var lines=new StackPanel{VerticalAlignment=VerticalAlignment.Center};
            if(context!=null)lines.Children.Add(Text(context,13,Muted));
            lines.Children.Add(title);
            heading.Children.Add(lines);
            return heading;
        }
        internal static Window WindowOf(System.Drawing.Icon icon,double width,UIElement body,UIElement buttons){
            var layout=new DockPanel();
            if(buttons!=null) {
                var footer=new Border{Child=buttons,Padding=new Thickness(24,15,22,15),Background=ColorOf("#F8FAFF"),BorderThickness=new Thickness(0,1,0,0),BorderBrush=ColorOf("#E1E6F4")};
                DockPanel.SetDock(footer,Dock.Bottom);layout.Children.Add(footer);
            }
            layout.Children.Add(new ScrollViewer{Content=body,VerticalScrollBarVisibility=ScrollBarVisibility.Auto,Focusable=false});
            return new Window{Title="Pinbase Desktop",Width=width,SizeToContent=SizeToContent.Height,WindowStartupLocation=WindowStartupLocation.CenterScreen,
                MaxHeight=Math.Min(780,SystemParameters.WorkArea.Height-32),ResizeMode=ResizeMode.NoResize,Background=Brushes.White,
                FontFamily=new FontFamily("Segoe UI"),UseLayoutRounding=true,Content=layout,
                Icon=Imaging.CreateBitmapSourceFromHIcon(icon.Handle,Int32Rect.Empty,System.Windows.Media.Imaging.BitmapSizeOptions.FromEmptyOptions())};
        }
        static ToggleButton Switch(string name,string does,Panel rows){
            var toggle=new ToggleButton{Width=46,Height=26,Margin=new Thickness(16,0,0,0),VerticalAlignment=VerticalAlignment.Center,Cursor=System.Windows.Input.Cursors.Hand,
                Template=Template("ToggleButton","<Border Name='Focus' BorderThickness='2' BorderBrush='Transparent' CornerRadius='15' Margin='-3' Padding='1'><Border Name='Track' CornerRadius='13' Background='#54637B'><Ellipse Name='Knob' Width='20' Height='20' Fill='White' HorizontalAlignment='Left' Margin='3,0'/></Border></Border><ControlTemplate.Triggers><Trigger Property='IsChecked' Value='True'><Setter TargetName='Track' Property='Background' Value='#2B62E6'/><Setter TargetName='Knob' Property='HorizontalAlignment' Value='Right'/></Trigger><Trigger Property='IsKeyboardFocused' Value='True'><Setter TargetName='Focus' Property='BorderBrush' Value='#101E41'/></Trigger></ControlTemplate.Triggers>")};
            AutomationProperties.SetName(toggle,name);
            AutomationProperties.SetHelpText(toggle,does);
            var row=new DockPanel{Margin=new Thickness(15,13,15,14),Background=Brushes.Transparent};
            DockPanel.SetDock(toggle,Dock.Right);row.Children.Add(toggle);
            var label=new StackPanel();
            label.Children.Add(Text(name,14,Ink,true));
            label.Children.Add(Text(does,13,Muted));
            label.MouseLeftButtonUp+=(s,e)=>toggle.IsChecked=toggle.IsChecked!=true;
            row.Children.Add(label);
            if(rows.Children.Count>0) rows.Children.Add(Divider());
            rows.Children.Add(row);
            return toggle;
        }

        // keep: what is to become of a kept hook, with its id
        public HooksDialog(Func<string,string,string> translate,System.Drawing.Icon icon,Action<bool,bool> save,Action<string,string> keep){
            T=translate;answer=keep;
            var body=new StackPanel{Margin=new Thickness(24,20,24,20)};
            title=Text("",21,Ink,true);
            body.Children.Add(Heading("M11,1L3,13H9L7,23 17,9H11Z",Environment.MachineName,title));
            var rows=new StackPanel();
            show=Switch(T("Hooks anzeigen","Show hooks"),
                T("Pinbase liest die Hooks von Claude Code und Codex, auch die mit einer Uhrzeit, und wann Hooks gelaufen sind.",
                  "Pinbase reads the hooks of Claude Code and Codex, including scheduled ones, and when hooks ran."),rows);
            accept=Switch(T("Hooks aus Pinbase annehmen","Accept hooks from Pinbase"),
                T("Jeden neuen, geänderten oder zurückgeholten Hook bestätigst du hier einzeln. Bei Schutz-Hooks und Hooks, die nicht aus Pinbase kommen, auch das Ausschalten und Löschen. Alles andere geht ohne Nachfrage.",
                  "You confirm every new, changed or brought back hook here. For protection hooks and hooks that don’t come from Pinbase, also turning off and deleting. Everything else works without asking."),rows);
            // Accepting needs the list, because Pinbase shows there what became of a hook.
            accept.Checked+=(s,e)=>show.IsChecked=true;
            show.Unchecked+=(s,e)=>accept.IsChecked=false;
            var box=Box(rows);box.Margin=new Thickness(0,16,0,0);body.Children.Add(box);switches.Add(box);
            running=Text(StillRunning(T),13,Ink,true);
            running.Margin=new Thickness(0,14,0,0);body.Children.Add(running);
            accept.Checked+=(s,e)=>Note();
            accept.Unchecked+=(s,e)=>Note();
            Note();
            keptTitle=Text(T("Aufbewahrte Hooks","Kept hooks"),14.5,Ink,true);
            keptTitle.Margin=new Thickness(0,20,0,0);body.Children.Add(keptTitle);
            keptBox=Box(kept);body.Children.Add(keptBox);
            var note=Text(T("Für die Anzeige werden Name, Zeitpunkt, Filter, Programm und Dateiname, wo der Hook eingetragen ist, ob er an und erlaubt ist, wann Hooks aus Pinbase gelaufen sind und mit welchem Ergebnis, und bei festen Uhrzeiten der letzte und nächste Start gesendet. Bei Schutz-Hooks sieht Pinbase außerdem die Liste der Dateien oder Befehle, die du eingegeben hast. Ändert jemand auf diesem PC einen Hook aus Pinbase, sieht Pinbase auch das neue Zeitlimit und die neue Liste. Schlüssel, weitere Teile von Befehlen und Auftragstexte bleiben auf diesem PC.",
                            "To show them, Pinbase receives the name, time, filter, program and file name, where the hook is registered, whether it is on and allowed, when hooks from Pinbase ran and with which result and, for set times, the last and next start. For protection hooks, Pinbase also sees the list of files or commands you entered. If someone changes a hook from Pinbase on this PC, Pinbase also sees the new time limit and the new list. Keys, other parts of commands and task texts stay on this PC."),13,Muted);
            note.Margin=new Thickness(0,14,0,0);body.Children.Add(note);switches.Add(note);
            var stored=Text(T("Gibst du in Pinbase einen Befehl ein, wird er verschlüsselt gespeichert, bis du ihn hier bestätigst, höchstens 7 Tage. In Sicherungen bleibt er verschlüsselt rund 14 Tage länger. Schaltest du in Pinbase einen Hook aus, der nicht von dort kommt, oder löschst ihn, bleibt sein Text verschlüsselt auf diesem PC.",
                              "A command you enter in Pinbase is stored encrypted until you confirm it here, for 7 days at most. It stays encrypted in backups for about 14 more days. If you turn off or delete a hook in Pinbase that doesn’t come from there, its text stays encrypted on this PC."),13,Muted);
            stored.Margin=new Thickness(0,9,0,0);body.Children.Add(stored);switches.Add(stored);

            var buttons=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right};
            win=WindowOf(icon,510,body,buttons);
            buttons.Children.Add(later=ButtonOf("",false,win.Hide));
            buttons.Children.Add(store=ButtonOf(T("Speichern","Save"),true,()=>{win.Hide();save(show.IsChecked==true,accept.IsChecked==true);}));
            Arrange();
            win.Closing+=(s,e)=>{if(!closing){e.Cancel=true;win.Hide();}};
        }
        void Arrange(){
            title.Text=Connected?T("Hooks in Pinbase verwalten?","Manage hooks in Pinbase?"):keptTitle.Text;
            later.Content=Connected?T("Nicht jetzt","Not now"):T("Schließen","Close");
            foreach(var part in switches)part.Visibility=Connected?Visibility.Visible:Visibility.Collapsed;
            store.Visibility=switches[0].Visibility;
            keptTitle.Visibility=Connected && HasKept?Visibility.Visible:Visibility.Collapsed;
            keptBox.Visibility=HasKept?Visibility.Visible:Visibility.Collapsed;
            keptBox.Margin=new Thickness(0,Connected?8:16,0,0);
        }
        // The kept hooks that stand in no file now, of every connection this PC ever had
        public void SetKept(IEnumerable items){
            // The buttons are made anew, so the one with the focus gives it to the button at its place.
            var old=Rows();
            int at=old.FindIndex(b=>b.IsKeyboardFocused);
            kept.Children.Clear();
            foreach(Row item in items){
                string id=(string)item["id"],name=(item["name"] as string??"Hook")+" · "+HookDialog.ToolName((string)item["tool"]),until=item["until"] as string;
                var facts=new List<string>();
                if((bool)item["off"])facts.Add(T("Ausgeschaltet","Turned off"));
                if(until!=null)facts.Add(String.Format(T("Aufbewahrt bis {0}","Kept until {0}"),DateTime.Parse(until,System.Globalization.CultureInfo.InvariantCulture)
                    .ToString(T("d. MMMM yyyy","MMMM d, yyyy"),System.Globalization.CultureInfo.GetCultureInfo(T("de-DE","en-US")))));
                if(!(bool)item["readable"])facts.Add(T("Lässt sich auf diesem PC nicht mehr öffnen","Can no longer be opened on this PC"));
                var row=new StackPanel{Margin=new Thickness(15,12,15,13)};
                row.Children.Add(Text(name,14,Ink,true));
                row.Children.Add(Text(String.Join(" · ",facts),13,Muted));
                var choices=new WrapPanel{Margin=new Thickness(0,8,0,0)};
                if((bool)item["readable"])choices.Children.Add(Choice(T("Zurückholen","Bring back"),name,()=>answer("keptBack",id)));
                choices.Children.Add(Choice(T("Endgültig löschen","Delete for good"),name,()=>answer("keptDrop",id)));
                row.Children.Add(choices);
                if(HasKept)kept.Children.Add(Divider());
                kept.Children.Add(row);
            }
            Arrange();
            var now=Rows();
            if(at>=0)(now.Count>0?now[Math.Min(at,now.Count-1)]:later).Focus();
        }
        List<Button> Rows(){return kept.Children.OfType<StackPanel>().SelectMany(row=>((WrapPanel)row.Children[2]).Children.OfType<Button>()).ToList();}
        static Button Choice(string label,string name,Action click){
            var button=ButtonOf(label,false,click);
            button.IsCancel=false;button.FontSize=13;button.MinHeight=32;button.Padding=new Thickness(11,3,11,4);button.Margin=new Thickness(0,0,8,0);
            AutomationProperties.SetName(button,label+": "+name);
            return button;
        }
        // What the worker has stored. A window that is open keeps the choice made in it, unless accepting
        // was switched off somewhere else.
        public void SetSaved(bool shown,bool accepted){
            if(!Connected){Connected=true;Arrange();}
            if(savedAccept && !accepted)accept.IsChecked=false;
            savedShow=shown;savedAccept=shown && accepted;
            if(!win.IsVisible)Restore();
            Note();
        }
        // Only for someone who is switching it off
        void Note(){running.Visibility=savedAccept && accept.IsChecked!=true?Visibility.Visible:Visibility.Collapsed;}
        // "That wasn't me" switched off, but could not save that yet. The switch must not say otherwise,
        // or saving the window as it is would turn accepting on again.
        public void Refused(){SetSaved(savedShow,false);}
        void Restore(){show.IsChecked=savedShow;accept.IsChecked=savedAccept;}
        public void Open(){
            if(!win.IsVisible)Restore();
            if(!prepared){ElementHost.EnableModelessKeyboardInterop(win);prepared=true;}
            win.Show();win.Activate();
        }
        public bool Check(){
            if(Connected || HasKept || keptBox.Visibility==Visibility.Visible)return false;
            SetKept(new[]{new Row{{"id","a"},{"name",null},{"tool","codex"},{"off",true},{"until",null},{"readable",true}},
                new Row{{"id","b"},{"name","x"},{"tool","claude"},{"off",false},{"until","2026-10-28T10:00:00.000Z"},{"readable",false}}});
            if(!HasKept || Rows().Count!=3 || title.Text!=keptTitle.Text || store.Visibility==Visibility.Visible)return false;
            SetSaved(true,false);
            if(title.Text==keptTitle.Text || keptTitle.Visibility!=Visibility.Visible || store.Visibility!=Visibility.Visible)return false;
            SetKept(new Row[0]);
            if(HasKept || keptTitle.Visibility==Visibility.Visible)return false;
            if(show.IsChecked!=true || accept.IsChecked!=false)return false;
            SetSaved(true,true);
            if(accept.IsChecked!=true)return false;
            if(running.Visibility==Visibility.Visible)return false;
            show.IsChecked=false;
            if(accept.IsChecked!=false || running.Visibility!=Visibility.Visible)return false;
            accept.IsChecked=true;
            if(show.IsChecked!=true || running.Visibility==Visibility.Visible)return false;
            SetSaved(false,false);
            return show.IsChecked==false && accept.IsChecked==false && !win.IsVisible;
        }
        public void Dispose(){closing=true;win.Close();}
    }
}
