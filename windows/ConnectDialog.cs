using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Forms.Integration;

namespace Pinbase {
    // Connects this PC. The yes is given in the browser.
    sealed class ConnectDialog:IDisposable {
        readonly Func<string,string,string> T;
        readonly Window win;
        readonly StackPanel body=new StackPanel{Margin=new Thickness(24,20,24,24)};
        readonly TextBlock title=HooksDialog.Text("",21,Ui.Ink,true),text=HooksDialog.Text("",14,Ui.Muted);
        readonly Button action;
        bool closing;
        internal ConnectDialog(Func<string,string,string> translate,System.Drawing.Icon icon,Action connect,Action closed,Action chat=null) {
            T=translate;
            body.Children.Add(HooksDialog.Heading(Ui.Pc,null,title));
            text.Margin=new Thickness(0,18,0,18);body.Children.Add(text);
            action=HooksDialog.ButtonOf("",true,()=>{action.IsEnabled=false;connect();});
            action.Margin=new Thickness();action.MinHeight=42;body.Children.Add(action);
            if(chat!=null) {
                var without=HooksDialog.ButtonOf(T("Ohne Verbindung chatten","Chat without connecting"),false,chat);
                // Escape closes nothing here.
                without.IsCancel=false;
                without.Margin=new Thickness(0,10,0,0);without.MinHeight=42;body.Children.Add(without);
            }
            win=HooksDialog.WindowOf(icon,600,body,null);
            win.ResizeMode=ResizeMode.CanMinimize;
            win.Closed+=(s,e)=>{if(!closing)closed();};
            Update("welcome");
        }
        // welcome, waiting for the browser, retry or expired
        internal void Update(string state) {
            bool waiting=state=="waiting",retry=state=="retry" || state=="expired";
            title.Text=waiting?T("Im Browser bestätigen","Confirm in your browser"):
                retry?T("Noch nicht verbunden","Not connected yet"):T("Diesen PC verbinden","Connect this PC");
            text.Text=waiting?T("Bestätige die Verbindung in Pinbase. Dieses Fenster schließt sich danach automatisch.",
                    "Confirm the connection in Pinbase. This window will close automatically."):
                state=="expired"?T("Die Anfrage ist abgelaufen. Starte die Verbindung noch einmal.",
                    "The request expired. Start a new connection to try again."):
                retry?T("Pinbase ist nicht erreichbar. Prüfe deine Internetverbindung und versuche es erneut.",
                    "Could not reach Pinbase. Check your internet connection and try again."):
                T("Du bestätigst im Browser. Danach richtest du Codex, Claude Code oder beide ein.",
                    "You confirm in the browser. Then you set up Codex, Claude Code or both.");
            action.Content=waiting?T("Browser erneut öffnen","Reopen browser"):
                retry?T("Erneut versuchen","Try again"):T("Mit Pinbase verbinden","Connect to Pinbase");
            action.IsEnabled=true;
        }
        internal void Open() {
            ElementHost.EnableModelessKeyboardInterop(win);
            win.Show();Activate();
        }
        internal void Activate() {
            if(win.WindowState==WindowState.Minimized)win.WindowState=WindowState.Normal;
            win.Activate();
        }
        internal bool Check() {
            foreach(string state in new[]{"waiting","retry","expired","welcome"})Update(state);
            return !win.IsVisible && action.IsEnabled && title.Text!="" && text.Text!="";
        }
        public void Dispose() { closing=true;win.Close(); }
    }
}
