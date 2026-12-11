import type { ExternalPluginConfig } from '@windy/interfaces';

const config: ExternalPluginConfig = {
    name: 'windy-plugin-voyage-tracker',
    version: '0.1.0',
    icon: '🚢',
    title: 'Voyage Tracker',
    description: 'Merchant ship voyage tracking: route, ETA, daily position reports and weather along the route.',
    author: 'moskva1988',
    repository: 'https://github.com/moskva1988/windy-plugin-voyage-tracker',
    desktopUI: 'rhpane',
    desktopWidth: 460,
    mobileUI: 'fullscreen',
    routerPath: '/voyage-tracker/:v?',
    private: true,
};

export default config;
