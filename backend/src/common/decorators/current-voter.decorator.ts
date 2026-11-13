import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface AuthenticatedVoter {
  voterId: string;
  externalId: string;
  fullName: string;
  isEligible: boolean;
}

export const CurrentVoter = createParamDecorator(
  (data: keyof AuthenticatedVoter | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest<{ user?: AuthenticatedVoter }>();
    const user = request.user;
    return data ? user?.[data] : user;
  },
);

