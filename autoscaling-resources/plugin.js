var api = parent.pluginApi('autoscaling-plugin');

api.register({
    UiInit: function() {
        api.addMainTab(
            'Autoscaling',
            'autoscaling-main',
            'plugin/autoscaling-plugin/autoscaling-tab.html',
            { icon: 'fa-line-chart' }
        );
    }
});

api.ready();
