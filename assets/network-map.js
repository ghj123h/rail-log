"use strict";
window.RailNetworkMap = {
  instance: null,
  pending: null,
  init(records, options = {}) {
    const {title = '总线路图', includeIntermediateStations = false, showStations = includeIntermediateStations, onReady = null} = options;
    this.title = title;
    this.includeIntermediateStations = includeIntermediateStations;
    this.showStations = showStations;
    this.onReady = onReady;
    const section = document.getElementById('network-map-section');
    const summary = document.getElementById('network-map-summary');
    if (summary) summary.textContent = `${records.length} 条记录`;
    if (section && 'open' in section) {
      section.addEventListener('toggle', () => {
        if (section.open) this.mount(records);
      });
      if (section.open) this.mount(records);
    } else if (section) {
      this.mount(records);
    }
  },
  mount(records) {
    if (this.instance) return Promise.resolve(this.instance);
    if (this.pending) return this.pending;
    this.pending = this.load(records).finally(() => { this.pending = null; });
    return this.pending;
  },
  async load(records) {
    const message = document.getElementById('map-message');
    const summary = document.getElementById('network-map-summary');
    try {
      if (!records.length) {
        if (message) {
          message.hidden = false;
          message.textContent = '暂无可供绘制的实测记录。';
        }
        if (summary) summary.textContent = '0 趟';
        return null;
      }
      const routes = await Promise.all(records.map(async record => {
        const response = await fetch(`records/${record.id}.route.json`, {cache: 'no-cache'});
        if (!response.ok) throw new Error(`未能载入 ${record.train} 线路数据，请刷新后再试。`);
        return response.json();
      }));
      const route = window.RailNetworkData.build(records, routes, {includeIntermediateStations: this.includeIntermediateStations});
      const stationScope = this.includeIntermediateStations ? '沿途各站' : '起止与交汇站';
      const hasMetro = Boolean(route.metroSegments?.length);
      const hasConventional = Boolean(route.conventionalSegments?.length);
      const hasHighSpeed = (hasConventional || hasMetro) ? Boolean(route.highSpeedSegments?.length) : true;
      const trackParts = [
        hasHighSpeed ? '琥珀色为高铁实测轨迹' : '',
        hasConventional ? '薄荷绿为普速实测轨迹' : '',
        hasMetro ? '紫罗兰色为地铁实测轨迹' : ''
      ].filter(Boolean);
      const trackDesc = trackParts.length > 1
        ? trackParts.join('，')
        : hasMetro
          ? '紫罗兰色为 GNSS 实测轨迹'
          : hasConventional
            ? '薄荷绿为 GNSS 实测轨迹'
            : '琥珀色为 GNSS 实测轨迹';
      const accessibleLabel = this.showStations
        ? `${records.length} 趟运行实测汇总的${this.title}，共标注 ${route.stations.length} 座${stationScope}。${trackDesc}，蓝色为黄河与长江。`
        : `${records.length} 趟运行实测汇总的${this.title}。${trackDesc}，蓝色为黄河与长江。`;
      const instance = await window.RailRouteMap.mount({id: 'network', title: this.title, routeMap: route}, {
        labelPlacement: 'auto',
        showStations: this.showStations,
        accessibleLabel
      });
      if (instance) {
        this.instance = instance;
        if (summary) summary.textContent = this.showStations ? `${records.length} 趟 · ${route.stations.length} 站` : `${records.length} 趟`;
        this.onReady?.(instance, route);
      }
      return instance;
    } catch (error) {
      if (message) {
        message.hidden = false;
        message.textContent = `${this.title}未能绘制：${error.message}`;
      }
      return null;
    }
  }
};
