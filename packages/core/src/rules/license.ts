/**
 * 许可证判定。纯规则表，不接受模型参与——许可证是事实，不是观点。
 * 口径面向「个人自用 + 可能衍生到自己的商业项目」两种用途中最保守的一个。
 */
import type { BusFactorRisk, LicenseInfo } from '../types/domain.ts';

const NONE_RISK = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  'WTFPL',
  'Zlib',
  'BSL-1.0',
]);

const CAUTION_PREFIX = ['GPL-', 'LGPL-', 'AGPL-', 'MPL-', 'EPL-', 'CDDL-', 'OSL-'];

interface LicenseNote {
  summary: string;
}

/**
 * 常见许可证的一句话中文说明。界面上鼠标悬停显示——协议名缩写本身不含信息量，
 * 用户需要知道的是「能不能商用、要不要开源」。
 */
const NOTES: Record<string, LicenseNote> = {
  MIT: { summary: '最宽松：保留版权声明即可商用、修改、再分发。' },
  'Apache-2.0': { summary: '可商用：保留声明、说明修改处；附专利授权，条款比 MIT 更严谨。' },
  'BSD-2-Clause': { summary: '可商用：保留版权声明与免责条款即可。' },
  'BSD-3-Clause': { summary: '可商用：保留声明，且不得用原作者名义为你的产品背书。' },
  ISC: { summary: '等价于简化版 MIT：保留声明即可商用。' },
  '0BSD': { summary: '零条件：连保留声明都不要求。' },
  'MPL-2.0': { summary: '文件级开源：改过的文件需以 MPL 公开，其他文件可闭源。' },
  'EPL-2.0': { summary: '文件级开源：修改部分需以 EPL 公开，可与其他代码组合。' },
  'LGPL-3.0': { summary: '弱传染：动态链接可闭源，修改库本身需开源。' },
  'GPL-3.0': { summary: '强传染：衍生作品整体须以 GPL 开源，商用须一并开源。' },
  'AGPL-3.0': { summary: '最强传染：以网络服务形式提供也算分发，须开源你的修改。' },
  'CC0-1.0': { summary: '公共领域：放弃全部权利，无任何限制。' },
  Unlicense: { summary: '公共领域：无任何限制。' },
  'CC-BY-4.0': { summary: '署名即可：可商用，但须注明来源。' },
  'CC-BY-SA-4.0': { summary: '署名 + 相同方式共享：衍生作品须同协议发布。' },
};

export function licenseSummary(spdx: string | null | undefined): string {
  if (!spdx || spdx === 'NOASSERTION') {
    return '未声明可识别许可：默认保留所有权利，代码不可直接复用。';
  }
  const exact = NOTES[spdx];
  if (exact) return exact.summary;
  // 前缀匹配：GPL-2.0-only、AGPL-3.0-or-later 这类变体
  const prefix = Object.keys(NOTES).find((k) => spdx.startsWith(k.replace(/-\d+\.\d+$/, '')));
  if (prefix) return NOTES[prefix]!.summary;
  return '非标准许可证：条款需人工确认后再复用。';
}

export function assessLicense(spdx: string | null | undefined): LicenseInfo {
  if (!spdx || spdx === 'NOASSERTION' || spdx === '') {
    return {
      spdx: spdx ?? null,
      risk: 'high',
      reason: '未声明可识别的开源许可证，默认视为保留所有权利，不可直接复用代码。',
      summary: licenseSummary(spdx),
    };
  }
  if (NONE_RISK.has(spdx)) {
    return { spdx, risk: 'none', reason: `${spdx} 宽松许可证，商用与二次分发无附加义务。`, summary: licenseSummary(spdx) };
  }
  if (CAUTION_PREFIX.some((p) => spdx.startsWith(p))) {
    const isNetworkCopyleft = spdx.startsWith('AGPL');
    return {
      spdx,
      risk: 'caution',
      reason: isNetworkCopyleft
        ? 'AGPL：若以网络服务形式对外提供，需以同许可证开源你的修改。'
        : '传染性许可证：链接或修改后衍生作品可能需以同许可证发布。',
      summary: licenseSummary(spdx),
    };
  }
  return { spdx, risk: 'caution', reason: '非标准许可证，条款需人工确认。', summary: licenseSummary(spdx) };
}

/**
 * 巴士系数：没有贡献者数据时诚实返回 unknown，不用 star 数硬凑。
 * 阈值取自「单人维护的项目在 6 个月内停更概率显著上升」这一经验判断，仅为粗筛信号。
 */
export function assessBusFactor(
  contributors: number | null | undefined,
  commitPerWeek90: number,
): { busFactorRisk: BusFactorRisk; note: string } {
  if (contributors === null || contributors === undefined) {
    return {
      busFactorRisk: 'unknown',
      note: `缺少贡献者数据；近 90 天 ${commitPerWeek90.toFixed(1)} 次提交/周。`,
    };
  }
  if (contributors <= 2) return { busFactorRisk: 'high', note: `${contributors} 位贡献者，单点依赖风险高。` };
  if (contributors < 10) return { busFactorRisk: 'medium', note: `${contributors} 位贡献者，核心维护者集中。` };
  return { busFactorRisk: 'low', note: `${contributors} 位贡献者，维护面较分散。` };
}
