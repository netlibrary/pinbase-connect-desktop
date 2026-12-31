using System;
using System.Globalization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Threading;

namespace Pinbase {
    sealed partial class TrayMenu {
        readonly DispatcherTimer pauseTimer=new DispatcherTimer {Interval=TimeSpan.FromSeconds(1)};
        NotificationPreferences preferences;
        long displayedUntil;
        Action silence;
        string ModeName(NotificationMode mode) {
            switch(mode) {
                case NotificationMode.All:return T("Alle","All");
                case NotificationMode.Muted:return T("Stumm","Muted");
                default:return T("Nur wichtige","Important only");
            }
        }
        internal void BindNotifications(NotificationPreferences settings,Action onQuiet) {
            preferences=settings;
            silence=onQuiet;
            Bind("Notifications","",()=>ShowNotifications(true));
            Bind("NotificationBack",T("Benachrichtigungen","Notifications"),()=>ShowNotifications(false));
            AutomationProperties.SetName(Get<Button>("NotificationBack"),T("Benachrichtigungen, zurück zum Menü","Notifications, back to menu"));
            AddChoice(NotificationMode.All,T("Auch wenn ein Agent geantwortet hat.","Include replies from agents."));
            AddChoice(NotificationMode.Important,T("Rückfragen, Freigaben und Probleme.","Questions, approvals and problems."));
            AddChoice(NotificationMode.Muted,T("Keine Pop-ups und keine Töne.","No pop-ups or sounds."));
            // Use the action on the button even if the pause ends in the instant it is clicked.
            Bind("PauseNotifications","",()=>Saved(preferences.Pause(displayedUntil==0)));
            pauseTimer.Tick+=(s,e)=>{if(displayedUntil!=preferences.PausedUntil)RefreshNotifications();};
            window.IsVisibleChanged+=(s,e)=>{pauseTimer.IsEnabled=Visible && displayedUntil!=0;};
            RefreshNotifications();
        }
        void AddChoice(NotificationMode mode,string description) {
            var choice=Ui.Choice<RadioButton>(ModeName(mode),description,new Thickness(14,10,12,10));
            choice.Tag=mode;
            choice.Click+=(s,e)=>Saved(preferences.Choose(mode));
            Get<StackPanel>("NoticeChoices").Children.Add(choice);
        }
        void Saved(bool ok) {
            if(ok && preferences.Quiet)silence();
            RefreshNotifications(!ok);
        }
        void ShowNotifications(bool edit) {
            ShowPart("MainMenu",!edit);
            ShowPart("NotificationMenu",edit);
            RefreshNotifications();
            Get<ScrollViewer>("MenuScroll").ScrollToTop();
            if(Visible)Get<Button>(edit ? "NotificationBack" : "Notifications").Focus();
        }
        void RefreshNotifications(bool failed=false) {
            displayedUntil=preferences.PausedUntil;
            bool paused=displayedUntil!=0,muted=preferences.Mode==NotificationMode.Muted;
            string time=paused ? DateTimeOffset.FromUnixTimeMilliseconds(displayedUntil).ToLocalTime().ToString("HH:mm",CultureInfo.InvariantCulture) : "";
            string label=ModeName(preferences.Mode);
            string state=paused ? T("Pause bis ","Paused until ")+time : label;
            Fill("Notifications",T("Benachrichtigungen","Notifications"),HooksDialog.Text(state,13,"#2456DC"),state);
            var choices=Get<StackPanel>("NoticeChoices");
            choices.IsEnabled=!paused;
            choices.Opacity=paused ? 0.65 : 1;
            foreach(RadioButton radio in choices.Children)radio.IsChecked=(NotificationMode)radio.Tag==preferences.Mode;
            Get<TextBlock>("NoticeHint").Text=paused
                ? T("Pausiert bis "+time+". Danach wieder „"+label+"“.","Paused until "+time+". Then back to “"+label+"”.")
                : T("Offene Freigaben bleiben im Menü.","Pending approvals stay in the menu.");
            ShowPart("NoticeError",failed || preferences.ReadFailed);
            Get<TextBlock>("NoticeError").Text=failed
                ? T("Nicht gespeichert. Bitte erneut versuchen.","Not saved. Please try again.")
                : T("Einstellung nicht lesbar. Bitte erneut wählen.","Cannot read your preference. Please choose again.");
            var pause=Get<Button>("PauseNotifications");
            pause.Tag=paused ? "M6,4L19,12 6,20Z" : "M8,5V19 M16,5V19";
            pause.Content=paused ? T("Pause beenden","Resume notifications") : T("Für 1 Stunde pausieren","Pause for 1 hour");
            ShowPart("PauseNotifications",!muted);
            pauseTimer.IsEnabled=Visible && paused;
        }
    }
}
