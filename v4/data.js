/* CKOO AI OFFICE · Phase 01 — interactive edition (v4)
   Member and space copy follows scripts/Agents.gd in the Phase 01 Godot project.
   Pin and focus coordinates are normalised screen coordinates (u, v) from the
   Blender hero camera. */
window.CKOO = {
  image: { width: 3200, height: 1800 },

  members: [
    {
      id: 'gpt', name: 'GPT', initial: 'G', role: 'BOSS · 统筹',
      duty: '思考、规划、审核、统筹', area: 'GPT 独立办公室', zone: 'gpt',
      color: '#405C88', state: '第一阶段 · 场景演示',
      note: '真实任务状态留待第二阶段接入',
      pin: { u: 0.4492, v: 0.2225 },
      view: { u: 0.4498, v: 0.2652, z: 2.35 }
    },
    {
      id: 'doubao', name: '豆包', initial: '豆', role: '设计师',
      duty: '图片生成、视觉创作', area: '公共工作区', zone: 'work',
      color: '#C96A45', state: '第一阶段 · 场景演示',
      note: '真实任务状态留待第二阶段接入',
      pin: { u: 0.2250, v: 0.4250 },
      view: { u: 0.2282, v: 0.4704, z: 2.45 }
    },
    {
      id: 'hannes', name: 'Hannes', initial: 'H', role: 'DeepSeek',
      duty: '会议纪要、整理、海外研究', area: '公共工作区 · 会议记录工位', zone: 'work',
      color: '#4F6B57', state: '第一阶段 · 场景演示',
      note: '真实任务状态留待第二阶段接入',
      pin: { u: 0.2658, v: 0.3919 },
      view: { u: 0.2684, v: 0.4345, z: 2.45 }
    },
    {
      id: 'global', name: 'Global', initial: 'Gl', role: '情报研究',
      duty: 'X 搜索、提示词、创意发现', area: 'Web / 情报区', zone: 'intel',
      color: '#D2A24C', state: '第一阶段 · 场景演示',
      note: '真实任务状态留待第二阶段接入',
      pin: { u: 0.6839, v: 0.4796 },
      view: { u: 0.6817, v: 0.5257, z: 2.45 }
    },
    {
      id: 'web', name: 'Web', initial: 'W', role: '新闻组',
      duty: '新闻收集、日常记录、信息整理', area: 'Web / 情报区', zone: 'intel',
      color: '#7A4E33', state: '第一阶段 · 场景演示',
      note: '真实任务状态留待第二阶段接入',
      pin: { u: 0.7537, v: 0.5499 },
      view: { u: 0.7506, v: 0.5962, z: 2.45 }
    }
  ],

  zones: [
    {
      id: 'overview', index: '00', nav: '全景', name: '全景',
      kicker: 'THE WHOLE ROOM',
      title: '先看见空间，再看见人。',
      hint: '可指挥 · 5 位成员 · 6 个功能区',
      accent: '#B45F3C',
      body: '第一阶段的办公室已经就位：一间暖色微缩办公室，六个功能区、六个开放工位加一个独立工位，五位成员。你可以点开成员卡，让他们去开会、去茶歇、回工位或自由走位——人物会避让、经过自动玻璃门，并在椅子上坐下或起身。真实任务从接单到回传的闭环，留到第二阶段接入。',
      note: '可指挥版 · 点击人物打开卡片后选择动作；「自由走位」会收起卡片，等你点地面。视觉与灯光仍由 Blender / Cycles 离线渲染。',
      facts: [
        { value: '5', label: '位成员' },
        { value: '6', label: '个功能区' },
        { value: '6+1', label: '个工位' }
      ],
      members: ['gpt', 'doubao', 'hannes', 'global', 'web']
    },
    {
      id: 'gpt', index: '01', nav: 'GPT 办公室', name: 'GPT 独立办公室',
      kicker: 'PRIVATE STUDIO', title: 'GPT 独立办公室',
      accent: '#405C88', hint: '玻璃隔断 · 独立工位 · 书架与展画',
      body: '玻璃隔断内的一间独立办公室：面向房间的老板桌、书架、台灯与一排小画。这里是整间屋子的思考位。',
      members: ['gpt'],
      poly: [[0.3650, 0.3089], [0.4440, 0.3936], [0.5380, 0.2980], [0.4589, 0.2202]],
      view: { u: 0.4500, v: 0.2930, z: 2.0 }
    },
    {
      id: 'work', index: '02', nav: '公共工作区', name: '公共工作区',
      kicker: 'SHARED LONG TABLE', title: '公共工作区',
      accent: '#C96A45', hint: '4 个开放工位 · 其中 2 个预留',
      body: '一张长桌沿着白色展墙展开：4 个开放工位，2 个正在使用，2 个留白，等下一轮协作接入。',
      members: ['doubao', 'hannes'],
      poly: [[0.1750, 0.4882], [0.2566, 0.5932], [0.4435, 0.4024], [0.3605, 0.3131]],
      view: { u: 0.3050, v: 0.4450, z: 1.95 }
    },
    {
      id: 'meeting', index: '03', nav: '会议室', name: '会议室',
      kicker: 'GLASS MEETING ROOM', title: '会议室',
      accent: '#3F5D4A', hint: '5 座会议桌 · 显示屏 · 自动玻璃门',
      body: '三面玻璃的会议空间，一张五座木桌、独立显示屏和自动玻璃门；会议、讨论与临时评审都在这里发生。中央入口的玻璃门会在有人靠近时自动滑开。',
      members: [],
      poly: [[0.4586, 0.4398], [0.5769, 0.5684], [0.6692, 0.4605], [0.5512, 0.3429]],
      view: { u: 0.5600, v: 0.4400, z: 1.95 }
    },
    {
      id: 'lounge', index: '04', nav: '客厅', name: '客厅 / 休息区',
      kicker: 'THE LIVING ROOM', title: '客厅 / 休息区',
      accent: '#2F5138', hint: '沙发 · 茶几 · 地毯 · 绿植 · 一只猫',
      body: '绿色三人沙发、橘色单椅、圆形地毯和一只总在打盹的猫。这里是办公室的客厅，也是画面的中心。',
      members: [],
      poly: [[0.2786, 0.6267], [0.4064, 0.7914], [0.5753, 0.5922], [0.4468, 0.4510]],
      view: { u: 0.4300, v: 0.5950, z: 1.8 }
    },
    {
      id: 'tea', index: '05', nav: '茶水区', name: '茶水区',
      kicker: 'COFFEE, SLOWLY', title: '茶水区',
      accent: '#B5843F', hint: '茶水台 · 咖啡机 · 吧凳 · 小桌椅',
      body: '茶水台、咖啡机、杯具与绿色吧凳；靠近窗边的位置，留给短暂停下来的几分钟。',
      members: [],
      poly: [[0.4200, 0.8131], [0.5704, 1.0000], [0.6922, 0.8392], [0.5423, 0.6668]],
      view: { u: 0.5500, v: 0.8100, z: 2.0 }
    },
    {
      id: 'intel', index: '06', nav: '情报区', name: 'Web / 情报区',
      kicker: 'SIGNALS BY THE WINDOW', title: 'Web / 情报区',
      accent: '#7A4E33', hint: '双屏工位 · 新闻与 X 情报屏',
      body: '窗边的双屏工位：Global 与 Web 在这里搜索、收集、整理每天的信息。独立情报屏朝向房间，像一面小心的信号墙。',
      members: ['global', 'web'],
      poly: [[0.6214, 0.5895], [0.7629, 0.7416], [0.8412, 0.6336], [0.7009, 0.4937]],
      view: { u: 0.7300, v: 0.5400, z: 1.9 }
    }
  ]
};
