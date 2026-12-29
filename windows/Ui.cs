using System;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Interop;
using System.Windows.Markup;
using System.Windows.Media;
using System.Windows.Media.Animation;

namespace Pinbase {
    // Parts that the windows for agents and folders share.
    static class Ui {
        internal const string Ink=HooksDialog.Ink,Muted=HooksDialog.Muted,Blue="#2456DC",Green="#146C37",Amber="#885207",Surface="#F5F6FC";
        internal const string Pc="M21 2H3c-1.100 0-2 .9-2 2v12c0 1.100.9 2 2 2h7v2H8v2h8v-2h-2v-2h7c1.100 0 2-.9 2-2V4c0-1.100-.9-2-2-2zm0 14H3V4h18v12z";
        internal const string Folder="M9.170 6l2 2H20v10H4V6h5.170M10 4H4c-1.100 0-1.990.9-1.990 2L2 18c0 1.100.9 2 2 2h16c1.100 0 2-.9 2-2V8c0-1.100-.9-2-2-2h-8l-2-2z";
        internal const string Terminal="M20 4H4c-1.110 0-2 .9-2 2v12c0 1.100.89 2 2 2h16c1.100 0 2-.9 2-2V6c0-1.100-.89-2-2-2zm0 14H4V8h16v10zm-2-1h-6v-2h6v2zM7.500 17l-1.410-1.410L8.670 13l-2.590-2.590L7.500 9l4 4-4 4z";
        internal const string Done="M9 16.170L4.830 12l-1.420 1.410L9 19 21 7l-1.410-1.410z";
        internal const string Warning="M12 5.990L19.530 19H4.470L12 5.990M12 2L1 21h22L12 2zm1 14h-2v2h2v-2zm0-6h-2v4h2v-4z";
        internal const string Outside="M19 19H5V5h7V3H5c-1.110 0-2 .9-2 2v14c0 1.100.89 2 2 2h14c1.100 0 2-.9 2-2v-7h-2v7zM14 3v2h3.590l-9.830 9.830 1.410 1.410L19 6.410V10h2V3h-7z";
        internal static readonly FontFamily Mono=new FontFamily("Cascadia Mono, Consolas");
        const string Xmlns="xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'";

        // Without a color it takes the one of the text around it.
        internal static FrameworkElement Glyph(string data,double size,string color=null){
            // The menu draws its own signs as lines.
            var path=new System.Windows.Shapes.Path{Data=Geometry.Parse(data),Stroke=null};
            if(color!=null)path.Fill=HooksDialog.ColorOf(color);
            else path.SetBinding(System.Windows.Shapes.Shape.FillProperty,new System.Windows.Data.Binding{Path=new PropertyPath(System.Windows.Documents.TextElement.ForegroundProperty),RelativeSource=System.Windows.Data.RelativeSource.Self});
            return new Viewbox{Width=size,Height=size,VerticalAlignment=VerticalAlignment.Center,Child=new Canvas{Width=24,Height=24,Children={path}}};
        }
        internal static StackPanel Status(string glyph,string text,string color){
            var row=new StackPanel{Orientation=Orientation.Horizontal,VerticalAlignment=VerticalAlignment.Center};
            var mark=Glyph(glyph,16,color);mark.Margin=new Thickness(0,0,6,0);
            row.Children.Add(mark);
            row.Children.Add(HooksDialog.Text(text,13,color,true));
            return row;
        }
        internal static StackPanel Spinner(string text){
            var turn=new RotateTransform();
            var ring=new Canvas{Width=22,Height=22,RenderTransform=turn,RenderTransformOrigin=new Point(.5,.5),Margin=new Thickness(0,0,12,0),Children={
                new System.Windows.Shapes.Ellipse{Width=22,Height=22,Stroke=HooksDialog.ColorOf(HooksDialog.Line),StrokeThickness=3},
                new System.Windows.Shapes.Path{Data=Geometry.Parse("M11,1.5A9.5,9.5 0 0 0 4.3,17.7"),Stroke=HooksDialog.ColorOf(Blue),StrokeThickness=3}}};
            if(SystemParameters.ClientAreaAnimation)ring.Loaded+=(s,e)=>turn.BeginAnimation(RotateTransform.AngleProperty,new DoubleAnimation(0,360,TimeSpan.FromSeconds(1)){RepeatBehavior=RepeatBehavior.Forever});
            var row=new StackPanel{Orientation=Orientation.Horizontal};
            row.Children.Add(ring);
            row.Children.Add(HooksDialog.Text(text,14,Ink));
            return row;
        }
        // Enter and Escape press no button on their own. The window decides what Escape does.
        internal static Button ButtonOf(string label,bool primary,Dock side,Action click,bool leavesApp=false){
            var button=HooksDialog.ButtonOf(label,primary,click);
            button.IsDefault=button.IsCancel=false;
            if(side==Dock.Left)button.Margin=new Thickness();
            DockPanel.SetDock(button,side);
            if(leavesApp){
                var mark=Glyph(Outside,16);mark.Margin=new Thickness(8,0,0,0);
                button.Content=new StackPanel{Orientation=Orientation.Horizontal,Children={new TextBlock{Text=label},mark}};
                AutomationProperties.SetName(button,label);
            }
            return button;
        }
        internal static Button Link(string label,string name,Action click){
            var button=new Button{Content=label,Cursor=System.Windows.Input.Cursors.Hand,FontSize=14,FontWeight=FontWeights.SemiBold,Foreground=HooksDialog.ColorOf(Blue),VerticalAlignment=VerticalAlignment.Top,
                Margin=new Thickness(12,0,-7,0),Template=(ControlTemplate)XamlReader.Parse("<ControlTemplate "+Xmlns+" TargetType='Button'><Border Name='Focus' BorderThickness='2' BorderBrush='Transparent' Background='Transparent' CornerRadius='6' Padding='5,7'><ContentPresenter/></Border><ControlTemplate.Triggers>"+
                    "<Trigger Property='IsMouseOver' Value='True'><Setter TargetName='Focus' Property='Background' Value='#EAF0FF'/></Trigger><Trigger Property='IsKeyboardFocused' Value='True'><Setter TargetName='Focus' Property='BorderBrush' Value='#101E41'/></Trigger></ControlTemplate.Triggers></ControlTemplate>")};
            AutomationProperties.SetName(button,name);
            button.Click+=(s,e)=>click();
            return button;
        }
        // A check box or radio button that fills its whole row.
        internal static T Choice<T>(string name,string does,Thickness padding) where T:ToggleButton,new(){
            bool radio=typeof(T)==typeof(RadioButton);
            string round=radio?"9":"3",mark=radio?"<Ellipse Name='Mark' Width='10' Height='10' Fill='#2B62E6' Visibility='Hidden'/>":
                "<Path Name='Mark' Data='M3.5,8L7,11.5 12.5,4.5' Width='16' Height='16' Stroke='White' StrokeThickness='2.2' Visibility='Hidden'/>";
            var lines=new StackPanel();
            lines.Children.Add(HooksDialog.Text(name,14,Ink,true));
            lines.Children.Add(HooksDialog.Text(does,13,Muted));
            var row=new T{Content=lines,Padding=padding,Cursor=System.Windows.Input.Cursors.Hand,
                Template=(ControlTemplate)XamlReader.Parse("<ControlTemplate "+Xmlns+" TargetType='"+typeof(T).Name+"'><Border Name='Row' Background='Transparent' CornerRadius='9' Padding='{TemplateBinding Padding}'><DockPanel>"+
                    "<Border Name='Focus' BorderThickness='2' BorderBrush='Transparent' CornerRadius='"+(radio?"13":"6")+"' Margin='-4,-2,8,0' Padding='2' VerticalAlignment='Top'><Border Name='Box' Width='18' Height='18' CornerRadius='"+round+"' BorderThickness='1.5' BorderBrush='#5B6A86' Background='White'><Grid Margin='-1.5'>"+mark+"</Grid></Border></Border>"+
                    "<ContentPresenter Name='Text'/></DockPanel></Border><ControlTemplate.Triggers>"+
                    "<Trigger Property='IsChecked' Value='True'><Setter TargetName='Mark' Property='Visibility' Value='Visible'/><Setter TargetName='Box' Property='BorderBrush' Value='#2B62E6'/>"+(radio?"":"<Setter TargetName='Box' Property='Background' Value='#2B62E6'/>")+"</Trigger>"+
                    "<Trigger Property='IsMouseOver' Value='True'><Setter TargetName='Row' Property='Background' Value='#EEF2FF'/></Trigger>"+
                    "<Trigger Property='IsKeyboardFocused' Value='True'><Setter TargetName='Focus' Property='BorderBrush' Value='#101E41'/></Trigger>"+
                    "<Trigger Property='IsEnabled' Value='False'><Setter TargetName='Box' Property='Opacity' Value='0.45'/></Trigger></ControlTemplate.Triggers></ControlTemplate>")};
            AutomationProperties.SetName(row,name);
            AutomationProperties.SetHelpText(row,does);
            return row;
        }
        // As much as possible is visible, and the buttons never leave the screen the window is on.
        internal static void KeepOnScreen(Window win){
            var source=PresentationSource.FromVisual(win);
            if(source==null){win.MaxHeight=SystemParameters.WorkArea.Height-32;return;}
            var area=System.Windows.Forms.Screen.FromHandle(new WindowInteropHelper(win).Handle).WorkingArea;
            var toUnits=source.CompositionTarget.TransformFromDevice;
            double top=toUnits.Transform(new Point(0,area.Top)).Y,end=toUnits.Transform(new Point(0,area.Bottom)).Y,foot=win.Top+win.ActualHeight;
            win.MaxHeight=end-top-32;
            if(foot>end)win.Top=Math.Max(top,end-win.ActualHeight);
            else if(win.Top<top && foot>top)win.Top=top;
        }
    }
}
