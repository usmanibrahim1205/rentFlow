import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { updateProfileSchema } from './user.schemas.js';

/** The signed-in user's own profile. Available to every role. */
export function createUserRoutes({ authenticate }) {
  const router = Router();

  router.use(authenticate);

  router.get('/me', (req, res) => {
    res.json({ user: req.user });
  });

  router.patch('/me', validate({ body: updateProfileSchema }), async (req, res) => {
    req.user.fullName = req.body.fullName;
    await req.user.save();
    res.json({ user: req.user });
  });

  return router;
}
