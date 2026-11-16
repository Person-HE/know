import type { ReactNode } from 'react';
import { motion, useReducedMotion, type Variants } from 'motion/react';
import { cn } from '@/shared/utils/cn';

/* v2 · motion 13 动效体系
   统一口径：入场只做 opacity + 小位移，时长 0.22~0.30s，
   缓动用编辑室纸感曲线；useReducedMotion 为真时完全不产生动画。
   不做夸张缩放/弹跳，避免桌面端长时间使用疲劳。 */

const EASE = [0.25, 0.8, 0.25, 1] as const;

const GROUP_VARIANTS: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.015, delayChildren: 0 } },
};

const ITEM_VARIANTS: Variants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { duration: 0.14, ease: EASE } },
};

function useVariants() {
  const reduce = useReducedMotion();
  return {
    reduce,
    group: (reduce ? undefined : GROUP_VARIANTS) as Variants | undefined,
    item: (reduce ? undefined : ITEM_VARIANTS) as Variants | undefined,
  };
}

/** 路由级容器：不做入场动画。
 *  0.22s 的淡入会让「点击 → 看到结果」之间多出一段空窗，桌面端高频切页时
 *  看起来就是「卡一下才反应」。导航反馈由 NavRail 的 pressable 负责，
 *  页面内容直接以最终态出现。 */
export function PageTransition({
  routeKey,
  children,
  className,
}: {
  routeKey: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div key={routeKey} className={cn('min-h-0', className)}>
      {children}
    </div>
  );
}

/** 卡片网格容器（motion.div） */
export function StaggerGrid({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const { reduce, group } = useVariants();
  return (
    <motion.div
      className={className}
      variants={group}
      initial={reduce ? false : 'hidden'}
      animate="show"
    >
      {children}
    </motion.div>
  );
}

/** 网格中的单卡（motion.div） */
export function StaggerCard({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const { item } = useVariants();
  return (
    <motion.div className={className} variants={item}>
      {children}
    </motion.div>
  );
}

/** 列表容器（motion.ul），保持 ul > li 的语义结构 */
export function StaggerList({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const { reduce, group } = useVariants();
  return (
    <motion.ul
      className={className}
      variants={group}
      initial={reduce ? false : 'hidden'}
      animate="show"
    >
      {children}
    </motion.ul>
  );
}

/** 列表项（motion.li） */
export function StaggerListItem({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const { item } = useVariants();
  return (
    <motion.li className={className} variants={item}>
      {children}
    </motion.li>
  );
}
