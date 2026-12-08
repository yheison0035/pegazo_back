import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
  UseInterceptors,
  UploadedFiles,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { EcommerceService } from './ecommerce.service';
import { CustomerAuthService } from './customer-auth.service';
import { StoreReviewsService } from '@/store-reviews/store-reviews.service';
import { CreateReviewDto } from '@/store-reviews/dto/create-review.dto';
import { reviewsConfig } from '@/common/store-components.util';
import { Public } from '@/auth/decorators/public.decorator';
import { CreateEcommerceOrderDto } from './dto/create-ecommerce-order.dto';
import {
  ForgotPasswordDto,
  LoginCustomerDto,
  RegisterCustomerDto,
  ResetPasswordDto,
  UpdateCustomerProfileDto,
} from './dto/customer-auth.dto';
import {
  CreateCustomerAddressDto,
  UpdateCustomerAddressDto,
} from './dto/customer-address.dto';
import { WebsiteGuard } from '@/common/guards/website.guard';
import { CustomerJwtGuard } from '@/common/guards/customer-jwt.guard';
import { Website } from '@/common/decorators/website.decorator';
import { CurrentCustomer } from '@/common/decorators/customer.decorator';
import { WebsiteContext } from '@/modules/website/interfaces/website-context.interface';

@Controller('ecommerce')
export class EcommerceController {
  constructor(
    private readonly ecommerceService: EcommerceService,
    private readonly customerAuth: CustomerAuthService,
    private readonly storeReviews: StoreReviewsService,
  ) {}

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('categories')
  getCategories(@Website() website: WebsiteContext) {
    return this.ecommerceService.getCategoriesWithProducts(website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('search/:term')
  search(@Param('term') term: string, @Website() website: WebsiteContext) {
    return this.ecommerceService.searchProducts(term, website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('novedades')
  getNovedades(@Website() website: WebsiteContext) {
    return this.ecommerceService.getNewProducts(10, website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('ofertas')
  getOfertas(@Website() website: WebsiteContext) {
    return this.ecommerceService.getOffers(10, website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('mas-vendidos')
  getBestSellers(@Website() website: WebsiteContext) {
    return this.ecommerceService.getBestSellers(10, website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('estrella')
  getFeatured(@Website() website: WebsiteContext) {
    return this.ecommerceService.getFeatured(10, website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('catalog')
  getCatalog(@Query() query: any, @Website() website: WebsiteContext) {
    return this.ecommerceService.getProductsCatalog(
      {
        categorySlug: query.category,
        mode: query.mode,
        colors: query.colors,
        brands: query.brands,
        minPrice: query.minPrice,
        maxPrice: query.maxPrice,
        sort: query.sort,
      },
      website,
    );
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Post('shipping/quote')
  quoteShipping(@Body() body: any, @Website() website: WebsiteContext) {
    return this.ecommerceService.quoteShippingOptions(website, {
      department: body?.department,
      subtotal: Number(body?.subtotal) || 0,
      carrierId: body?.carrierId,
    });
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('order/track')
  trackOrder(@Query() query: any, @Website() website: WebsiteContext) {
    return this.ecommerceService.trackOrder(
      website,
      query.ref,
      query.document,
    );
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('product/:slug')
  getProduct(@Param('slug') slug: string, @Website() website: WebsiteContext) {
    return this.ecommerceService.getProductBySlug(slug, website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('product/:slug/related')
  getRelatedProducts(
    @Param('slug') slug: string,
    @Query('limit') limit: string,
    @Website() website: WebsiteContext,
  ) {
    return this.ecommerceService.getRelatedProducts(
      slug,
      limit ? Number(limit) : 8,
      website,
    );
  }

  // ---- Reseñas (componente "reviews" de la tienda online) ----

  // Reseñas APROBADAS de un producto (paginadas). Si el componente está apagado
  // devuelve vacío, para que la tienda simplemente no muestre la sección.
  @Public()
  @UseGuards(WebsiteGuard)
  @Get('product/:slug/reviews')
  async getReviews(
    @Param('slug') slug: string,
    @Query('page') page: string,
    @Query('pageSize') pageSize: string,
    @Website() website: WebsiteContext,
  ) {
    const cfg = reviewsConfig(website.company);
    if (!cfg.enabled) {
      return { enabled: false, items: [], total: 0, summary: null, config: null };
    }
    const [list, summary, photos] = await Promise.all([
      this.storeReviews.listBySlug(
        slug,
        website,
        Number(page) || 1,
        Number(pageSize) || 10,
      ),
      this.storeReviews.summaryBySlug(slug, website),
      this.storeReviews.photoStripBySlug(slug, website),
    ]);
    return {
      enabled: true,
      ...list,
      summary,
      photos,
      // Lo que la tienda necesita para pintar/condicionar el formulario.
      config: {
        requirePurchase: cfg.requirePurchase,
        allowGuest: cfg.allowGuest,
        autoApprove: cfg.autoApprove,
      },
    };
  }

  // Subir fotos de evidencia para una reseña (estilo Mercado Libre). Devuelve
  // las URLs, que luego se envían en el POST de la reseña. Público + WebsiteGuard;
  // solo imágenes, máx. 5, 8 MB c/u.
  @Public()
  @UseGuards(WebsiteGuard)
  @Post('product/:slug/reviews/media')
  @UseInterceptors(
    FilesInterceptor('files', 5, { limits: { fileSize: 8 * 1024 * 1024 } }),
  )
  uploadReviewMedia(
    @UploadedFiles() files: Express.Multer.File[],
    @Website() website: WebsiteContext,
  ) {
    return this.storeReviews.uploadMedia(website, files);
  }

  // Enviar una reseña. Público; si el cliente tiene sesión se enlaza su cuenta
  // (y se marca "compra verificada" cuando compró el producto).
  @Public()
  @UseGuards(WebsiteGuard)
  @Post('product/:slug/reviews')
  async createReview(
    @Param('slug') slug: string,
    @Body() dto: CreateReviewDto,
    @Website() website: WebsiteContext,
    @Headers('authorization') authHeader?: string,
  ) {
    const customerId = await this.customerAuth.tryResolveCustomerId(
      authHeader,
      website.companyId,
    );
    return this.storeReviews.createPublic(slug, website, customerId, dto);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Get('sitemap/products')
  getProductsForSitemap(@Website() website: WebsiteContext) {
    return this.ecommerceService.getProductsForSitemap(website);
  }

  // Productos para el feed de Google Merchant (lo arma la tienda en XML).
  @Public()
  @UseGuards(WebsiteGuard)
  @Get('feed/products')
  getProductsForFeed(@Website() website: WebsiteContext) {
    return this.ecommerceService.getProductsForFeed(website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Post('checkout')
  async createOrder(
    @Body() dto: CreateEcommerceOrderDto,
    @Website() website: WebsiteContext,
    @Headers('authorization') authHeader?: string,
  ) {
    // Si el cliente inició sesión, se enlaza el pedido a su cuenta del CRM.
    const customerId = await this.customerAuth.tryResolveCustomerId(
      authHeader,
      website.companyId,
    );
    return this.ecommerceService.createOrder(dto, website, customerId);
  }

  // El cliente confirma su pedido desde el enlace del WhatsApp/correo. Público y
  // SIN WebsiteGuard: el token (128 bits, único) se basta solo, y el enlace puede
  // abrirse desde el dominio de la tienda o desde el dominio central de Pegazo
  // (cuando la confirmación se envía por el WhatsApp central), que no está atado
  // a una tienda concreta.
  @Public()
  @Post('order/confirm')
  confirmOrder(@Body('token') token: string) {
    return this.ecommerceService.confirmOrderByToken(token);
  }

  // Resumen del pedido para la página de confirmación. Público y sin WebsiteGuard
  // (el token lo autoriza). Devuelve solo lo necesario para que el cliente revise.
  @Public()
  @Get('order/by-token')
  getOrderByToken(@Query('t') token: string) {
    return this.ecommerceService.getOrderSummaryByToken(token);
  }

  // ---- Cuenta del cliente de la tienda online ----

  @Public()
  @UseGuards(WebsiteGuard)
  @Post('auth/register')
  register(
    @Body() dto: RegisterCustomerDto,
    @Website() website: WebsiteContext,
  ) {
    return this.customerAuth.register(dto, website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Post('auth/login')
  loginCustomer(
    @Body() dto: LoginCustomerDto,
    @Website() website: WebsiteContext,
  ) {
    return this.customerAuth.login(dto, website);
  }

  // Google multi-tenant: la tienda abre esta URL con ?return=<su-origen>.
  @Public()
  @Get('auth/google/start')
  async googleStart(@Query('return') ret: string, @Res() res: Response) {
    try {
      const url = await this.customerAuth.buildGoogleAuthUrl(ret);
      return res.redirect(url);
    } catch {
      const back = ret && /^https?:\/\//.test(ret) ? ret : '';
      return res.redirect(`${back}/mi-cuenta?gerror=1`);
    }
  }

  // Callback ÚNICO al que vuelve Google para todos los dominios.
  @Public()
  @Get('auth/google/callback')
  async googleCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
  ) {
    const url = await this.customerAuth.handleGoogleCallback(code, state);
    return res.redirect(url);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Post('auth/forgot-password')
  forgotPassword(
    @Body() dto: ForgotPasswordDto,
    @Website() website: WebsiteContext,
  ) {
    return this.customerAuth.forgotPassword(dto.email, website);
  }

  @Public()
  @UseGuards(WebsiteGuard)
  @Post('auth/reset-password')
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.customerAuth.resetPassword(dto.token, dto.password);
  }

  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Get('auth/me')
  me(@CurrentCustomer() customer: { id: number }) {
    return this.customerAuth.me(customer.id);
  }

  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Patch('auth/me')
  updateMe(
    @CurrentCustomer() customer: { id: number },
    @Body() dto: UpdateCustomerProfileDto,
  ) {
    return this.customerAuth.updateProfile(customer.id, dto);
  }

  // Detalle completo de un pedido del cliente logueado.
  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Get('orders/:code')
  myOrder(
    @Param('code') code: string,
    @CurrentCustomer() customer: { id: number },
  ) {
    return this.customerAuth.getMyOrder(customer.id, code);
  }

  // ---- Favoritos del cliente ----

  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Get('favorites')
  getFavorites(@CurrentCustomer() customer: { id: number }) {
    return this.ecommerceService.getFavorites(customer.id);
  }

  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Get('favorites/ids')
  getFavoriteIds(@CurrentCustomer() customer: { id: number }) {
    return this.ecommerceService.getFavoriteIds(customer.id);
  }

  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Post('favorites/:inventoryId')
  addFavorite(
    @Param('inventoryId') inventoryId: string,
    @CurrentCustomer() customer: { id: number },
    @Website() website: WebsiteContext,
  ) {
    return this.ecommerceService.addFavorite(
      website,
      customer.id,
      Number(inventoryId),
    );
  }

  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Delete('favorites/:inventoryId')
  removeFavorite(
    @Param('inventoryId') inventoryId: string,
    @CurrentCustomer() customer: { id: number },
  ) {
    return this.ecommerceService.removeFavorite(customer.id, Number(inventoryId));
  }

  // ---- Direcciones guardadas del cliente ----

  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Get('addresses')
  listAddresses(@CurrentCustomer() customer: { id: number }) {
    return this.ecommerceService.listAddresses(customer.id);
  }

  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Post('addresses')
  createAddress(
    @CurrentCustomer() customer: { id: number },
    @Body() dto: CreateCustomerAddressDto,
  ) {
    return this.ecommerceService.createAddress(customer.id, dto);
  }

  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Patch('addresses/:id')
  updateAddress(
    @Param('id') id: string,
    @CurrentCustomer() customer: { id: number },
    @Body() dto: UpdateCustomerAddressDto,
  ) {
    return this.ecommerceService.updateAddress(customer.id, Number(id), dto);
  }

  @Public()
  @UseGuards(WebsiteGuard, CustomerJwtGuard)
  @Delete('addresses/:id')
  deleteAddress(
    @Param('id') id: string,
    @CurrentCustomer() customer: { id: number },
  ) {
    return this.ecommerceService.deleteAddress(customer.id, Number(id));
  }
}
