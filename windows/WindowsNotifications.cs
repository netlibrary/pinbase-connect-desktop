using System;
using System.Runtime.InteropServices;
using Windows.Data.Xml.Dom;
using Windows.UI.Notifications;

namespace Pinbase {
    // The Start menu shortcut supplies the name and the icon. Its ID must also identify this process and each toast.
    sealed class WindowsNotifications {
        internal const string AppId="Pinbase.Desktop";
        [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
        static extern int SetCurrentProcessExplicitAppUserModelID(string appId);
        internal static void Identify() {SetCurrentProcessExplicitAppUserModelID(AppId);}

        readonly Action<Action> post;
        ToastNotifier notifier;
        ToastNotification current;
        internal WindowsNotifications(Action<Action> post) {this.post=post;}

        internal static ToastNotification Build(string title,string text) {
            var xml=new XmlDocument();
            xml.LoadXml("<toast duration='short'><visual><binding template='ToastGeneric'><text/><text/></binding></visual></toast>");
            var lines=xml.GetElementsByTagName("text");
            lines[0].InnerText=title;
            lines[1].InnerText=text;
            return new ToastNotification(xml) {Tag="Pinbase",ExpirationTime=DateTimeOffset.UtcNow.AddMinutes(2)};
        }
        internal bool Show(string title,string text,Action open) {
            try {
                if(notifier==null)notifier=ToastNotificationManager.CreateToastNotifier(AppId);
                if(notifier.Setting!=NotificationSetting.Enabled)return false;
                var toast=Build(title,text);
                // Keep the action on its own message, never on a shared "last request".
                toast.Activated+=(sender,args)=>Finish(sender,open);
                toast.Dismissed+=(sender,args)=>Finish(sender,null);
                toast.Failed+=(sender,args)=>Finish(sender,null);
                notifier.Show(toast);
                current=toast;
                return true;
            } catch {
                // Notifications are optional. Approvals remain available in the menu.
                notifier=null;
                return false;
            }
        }
        void Finish(ToastNotification toast,Action open) {
            post(()=>{
                if(current!=toast)return;
                current=null;
                if(open!=null)open();
            });
        }
        internal void Hide() {
            if(current==null)return;
            var toast=current;
            current=null;
            try {if(notifier!=null)notifier.Hide(toast);} catch {}
        }
    }
}
