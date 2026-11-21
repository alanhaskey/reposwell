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

export function assessLicense(spdx: string | null | undefined): LicenseInfo {
  if (!spdx || spdx === 'NOASSERTION' || spdx === '') {
    return {
      spdx: spdx ?? null,
      risk: 'high',
      reason: '未声明可识别的开源许可证，默认视为保留所有权利，不可直接复用代码。',
    };
  }
  if (NONE_RISK.has(spdx)) {
    return { spdx, risk: 'none', reason: `${spdx} 宽松许可证，商用与二次分发无附加义务。` };
  }
  if (CAUTION_PREFIX.some((p) => spdx.startsWith(p))) {
    const isNetworkCopyleft = spdx.startsWith('AGPL');
    return {
      spdx,
      risk: 'caution',
      reason: isNetworkCopyleft
        ? 'AGPL：若以网络服务形式对外提供，需以同许可证开源你的修改。'
        : '传染性许可证：链接或修改后衍生作品可能需以同许可证发布。',
    };
  }
  return { spdx, risk: 'caution', reason: '非标准许可证，条款需人工确认。' };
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
