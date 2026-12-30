import { Router, type IRouter } from "express";
import adminRouter from "./admin";
import healthRouter from "./health";
import publicMarketDataRouter from "./public-market-data";
import workspaceRouter from "./workspace";

const router: IRouter = Router();

router.use(healthRouter);
router.use(publicMarketDataRouter);
router.use(workspaceRouter);
router.use(adminRouter);

export default router;
