using System;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Forms.Integration;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;

namespace Pinbase {
    // Lets the user decide on this PC whether Pinbase may read the hooks. Off until saved here.
    sealed class HooksDialog:IDisposable {
        const string Ink="#101E41",Muted="#42516D",Blue="#2B62E6";
        const string Xmlns="xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'";
        readonly Window win;
        readonly ToggleButton show;
        bool closing,saved,prepared;

        static Brush ColorOf(string c){return (Brush)new BrushConverter().ConvertFromString(c);}
        static TextBlock Text(string text,double size,string color,bool bold=false){
            return new TextBlock{Text=text,TextWrapping=TextWrapping.Wrap,FontSize=size,LineHeight=size*1.42,
                FontWeight=bold?FontWeights.SemiBold:FontWeights.Normal,Foreground=ColorOf(color),VerticalAlignment=VerticalAlignment.Center};
        }
        static ControlTemplate Template(string type,string content){
            return (ControlTemplate)XamlReader.Parse("<ControlTemplate "+Xmlns+" TargetType='"+type+"'>"+content+"</ControlTemplate>");
        }
        static Button ButtonOf(string label,bool primary,Action click){
            var button=new Button{Content=label,MinHeight=38,MinWidth=87,Cursor=System.Windows.Input.Cursors.Hand,
                Margin=new Thickness(8,0,0,0),Padding=new Thickness(14,6,14,6),FontSize=14,FontWeight=FontWeights.SemiBold,
                Foreground=primary?Brushes.White:ColorOf("#2456DC"),Background=primary?ColorOf(Blue):Brushes.White,
                BorderBrush=ColorOf(primary?Blue:"#C6CFEA"),IsDefault=primary,IsCancel=!primary,
                Template=Template("Button","<Border Name='Surface' Background='{TemplateBinding Background}' BorderBrush='{TemplateBinding BorderBrush}' BorderThickness='1' CornerRadius='8' Padding='{TemplateBinding Padding}'><ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/></Border><ControlTemplate.Triggers><Trigger Property='IsMouseOver' Value='True'><Setter TargetName='Surface' Property='Opacity' Value='0.83'/></Trigger><Trigger Property='IsKeyboardFocused' Value='True'><Setter TargetName='Surface' Property='BorderBrush' Value='#101E41'/></Trigger></ControlTemplate.Triggers>")};
            button.Click+=(s,e)=>click();
            return button;
        }

        public HooksDialog(Func<string,string,string> T,System.Drawing.Icon icon,Action<bool> save){
            var body=new StackPanel{Margin=new Thickness(24,20,24,20)};
            var heading=new DockPanel();
            heading.Children.Add(new Border{Width=46,Height=46,Padding=new Thickness(12),CornerRadius=new CornerRadius(10),Background=ColorOf("#E1E7FF"),
                Margin=new Thickness(0,0,12,0),Child=new System.Windows.Shapes.Path{Data=Geometry.Parse("M11,1L3,13H9L7,23 17,9H11Z"),Fill=ColorOf(Blue),Stretch=Stretch.Uniform}});
            var title=new StackPanel{VerticalAlignment=VerticalAlignment.Center};
            title.Children.Add(Text(Environment.MachineName,13,Muted));
            title.Children.Add(Text(T("Hooks in Pinbase anzeigen?","Show hooks in Pinbase?"),21,Ink,true));
            heading.Children.Add(title);body.Children.Add(heading);

            string name=T("Hooks anzeigen","Show hooks");
            string does=T("Pinbase liest die Hooks von Claude Code und Codex, auch die mit einer Uhrzeit. Geändert wird nichts.",
                          "Pinbase reads the hooks of Claude Code and Codex, including scheduled ones. It changes nothing.");
            show=new ToggleButton{Width=46,Height=26,Margin=new Thickness(16,0,0,0),VerticalAlignment=VerticalAlignment.Center,Cursor=System.Windows.Input.Cursors.Hand,
                Template=Template("ToggleButton","<Border Name='Focus' BorderThickness='2' BorderBrush='Transparent' CornerRadius='15' Margin='-3' Padding='1'><Border Name='Track' CornerRadius='13' Background='#54637B'><Ellipse Name='Knob' Width='20' Height='20' Fill='White' HorizontalAlignment='Left' Margin='3,0'/></Border></Border><ControlTemplate.Triggers><Trigger Property='IsChecked' Value='True'><Setter TargetName='Track' Property='Background' Value='#2B62E6'/><Setter TargetName='Knob' Property='HorizontalAlignment' Value='Right'/></Trigger><Trigger Property='IsKeyboardFocused' Value='True'><Setter TargetName='Focus' Property='BorderBrush' Value='#101E41'/></Trigger></ControlTemplate.Triggers>")};
            AutomationProperties.SetName(show,name);
            AutomationProperties.SetHelpText(show,does);
            var row=new DockPanel{Margin=new Thickness(15,13,15,14),Background=Brushes.Transparent};
            DockPanel.SetDock(show,Dock.Right);row.Children.Add(show);
            var label=new StackPanel();
            label.Children.Add(Text(name,14,Ink,true));
            label.Children.Add(Text(does,13,Muted));
            label.MouseLeftButtonUp+=(s,e)=>show.IsChecked=show.IsChecked!=true;
            row.Children.Add(label);
            body.Children.Add(new Border{Child=row,CornerRadius=new CornerRadius(10),BorderBrush=ColorOf("#C6CFEA"),BorderThickness=new Thickness(1),Margin=new Thickness(0,16,0,0)});
            var note=Text(T("Gesendet werden Name, Zeitpunkt, Filter, Programm und Dateiname, wo der Hook eingetragen ist, ob er an und erlaubt ist und bei festen Uhrzeiten der letzte und nächste Start. Schlüssel, weitere Teile von Befehlen und Auftragstexte bleiben auf diesem PC.",
                            "Pinbase receives the name, time, filter, program and file name, where the hook is registered, whether it is on and allowed and, for set times, the last and next start. Keys, other parts of commands and task texts stay on this PC."),13,Muted);
            note.Margin=new Thickness(0,14,0,0);body.Children.Add(note);

            var buttons=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right};
            win=new Window{Title="Pinbase Desktop",Width=470,SizeToContent=SizeToContent.Height,WindowStartupLocation=WindowStartupLocation.CenterScreen,
                MaxHeight=Math.Min(730,SystemParameters.WorkArea.Height-32),ResizeMode=ResizeMode.NoResize,Background=Brushes.White,
                FontFamily=new FontFamily("Segoe UI"),UseLayoutRounding=true,
                Icon=Imaging.CreateBitmapSourceFromHIcon(icon.Handle,Int32Rect.Empty,System.Windows.Media.Imaging.BitmapSizeOptions.FromEmptyOptions())};
            buttons.Children.Add(ButtonOf(T("Nicht jetzt","Not now"),false,win.Hide));
            buttons.Children.Add(ButtonOf(T("Speichern","Save"),true,()=>{win.Hide();save(show.IsChecked==true);}));
            var layout=new DockPanel();
            var footer=new Border{Child=buttons,Padding=new Thickness(18,15,22,15),Background=ColorOf("#F8FAFF"),BorderThickness=new Thickness(0,1,0,0),BorderBrush=ColorOf("#E1E6F4")};
            DockPanel.SetDock(footer,Dock.Bottom);layout.Children.Add(footer);
            layout.Children.Add(new ScrollViewer{Content=body,VerticalScrollBarVisibility=ScrollBarVisibility.Auto});
            win.Content=layout;
            win.Closing+=(s,e)=>{if(!closing){e.Cancel=true;win.Hide();}};
        }
        // What the worker has stored. A window that is open keeps the choice made in it.
        public void SetSaved(bool value){
            saved=value;
            if(!win.IsVisible)show.IsChecked=value;
        }
        public void Open(){
            if(!win.IsVisible)show.IsChecked=saved;
            if(!prepared){ElementHost.EnableModelessKeyboardInterop(win);prepared=true;}
            win.Show();win.Activate();
        }
        public bool Check(){
            SetSaved(true);
            if(show.IsChecked!=true)return false;
            SetSaved(false);
            return show.IsChecked==false && !win.IsVisible;
        }
        public void Dispose(){closing=true;win.Close();}
    }
}
