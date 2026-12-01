import type { FastifyPluginAsync } from 'fastify'
import { actorId } from '../../http/actor'
import { sendSuccess } from '../../http/envelope'
import { requireHumanAuth } from '../../http/guards'
import { getPropertyActionIds } from '../../modules/me/propertyActions.service'

const propertyActionRoutes: FastifyPluginAsync = async (fastify) => {
    fastify.get(
        '/property-actions/ids',
        {preHandler:[requireHumanAuth()]},
        async(request, reply)=>{
            const result=await getPropertyActionIds(fastify,
                actorId(request))
            return sendSuccess(reply,result,200)
        }
    )
}

export default propertyActionRoutes