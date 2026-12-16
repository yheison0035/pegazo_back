import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { SubscriptionInterceptor } from './common/subscription.interceptor';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { BrandsModule } from './brands/brands.module';
import { CategoriesModule } from './categories/categories.module';
import { CustomersModule } from './customers/customers.module';
import { ExpensesModule } from './expenses/expenses.module';
import { FixedExpensesModule } from './fixed-expenses/fixed-expenses.module';
import { MembershipsModule } from './memberships/memberships.module';
import { LoansModule } from './loans/loans.module';
import { StorageModule } from './storage/storage.module';
import { ParkingModule } from './parking/parking.module';
import { InventoryModule } from './inventory/inventory.module';
import { SearchModule } from './search/search.module';
import { StockRequestsModule } from './stock-requests/stock-requests.module';
import { NotificationsModule } from './notifications/notifications.module';
import { PlatformPaymentModule } from './platform-payment/platform-payment.module';
import { PlatformAiModule } from './platform-ai/platform-ai.module';
import { PlatformSettingsModule } from './platform-settings/platform-settings.module';
import { PlatformLeadsModule } from './platform-leads/platform-leads.module';
import { DriveModule } from './drive/drive.module';
import { SupportModule } from './support/support.module';
import { AssetsModule } from './assets/assets.module';
import { LedgerAccountsModule } from './ledger-accounts/ledger-accounts.module';
import { AccountingModule } from './accounting/accounting.module';
import { TaxModule } from './tax/tax.module';
import { AccountantModule } from './accountant/accountant.module';
import { PartiesModule } from './parties/parties.module';
import { LocalsModule } from './locals/locals.module';
import { ProvidersModule } from './providers/providers.module';
import { PropertiesModule } from './properties/properties.module';
import { PropertyOwnersModule } from './property-owners/property-owners.module';
import { LeadsModule } from './leads/leads.module';
import { SalesModule } from './sales/sales.module';
import { UsersModule } from './users/users.module';
import { ConfigModule } from '@nestjs/config';

import { AuthModule } from './auth/auth.module';
import { PrismaModule } from './prisma.module';
import { PlansConfigModule } from './common/plans-config.module';
import { PlatformPlansModule } from './platform-plans/platform-plans.module';
import { VariantsModule } from './inventory/variants/variants.module';
import { EnumsModule } from './enums/enums.module';
import { EcommerceModule } from './ecommerce/ecommerce.module';
import { StoreReviewsModule } from './store-reviews/store-reviews.module';
import { WompiModule } from './wompi/wompi.module';
import { CompaniesModule } from './companies/companies.module';
import { ServicesModule } from './services/services.module';
import { AppointmentsModule } from './appointments/appointments.module';
import { MesasModule } from './mesas/mesas.module';
import { EmployeeChargesModule } from './employee-charges/employee-charges.module';
import { PushModule } from './push/push.module';
import { PayablesModule } from './payables/payables.module';
import { ComandasModule } from './comandas/comandas.module';
import { SuppliesModule } from './supplies/supplies.module';
import { RecipesModule } from './recipes/recipes.module';
import { BankModule } from './bank/bank.module';
import { CashModule } from './cash/cash.module';
import { PurchasesModule } from './purchases/purchases.module';
import { QuotesModule } from './quotes/quotes.module';
import { ReturnsModule } from './returns/returns.module';
import { WebsiteModule } from './modules/website/website.module';
import { StatisticsModule } from './statistics/statistics.module';
import { FiscalModule } from './fiscal/fiscal.module';
import { ExpenseCategoriesModule } from './expense-categories/expense-categories.module';
import { ChargeCategoriesModule } from './charge-categories/charge-categories.module';
import { PaymentMethodsModule } from './payment-methods/payment-methods.module';
import { FinancingModule } from './financing/financing.module';
import { BlogModule } from './blog/blog.module';
import { UnitsOfMeasureModule } from './units-of-measure/units-of-measure.module';
import { CustomerSegmentsModule } from './customer-segments/customer-segments.module';
import { RestDaysModule } from './rest-days/rest-days.module';
import { AuditModule } from './audit/audit.module';
import { CouponsModule } from './coupons/coupons.module';
import { AnnouncementsModule } from './announcements/announcements.module';
import { BusinessTypesModule } from './business-types/business-types.module';
import { ClinicalModule } from './clinical/clinical.module';
import { SubscriptionModule } from './subscription/subscription.module';
import { RealtimeModule } from './realtime/realtime.module';
import { VersionModule } from './version/version.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    // Rate-limiting global: máx. 100 peticiones por minuto por IP
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 100 }]),
    PrismaModule,
    PlansConfigModule,
    PlatformPlansModule,
    PlatformAiModule,
    PlatformSettingsModule,
    PlatformLeadsModule,
    DriveModule,
    AuthModule,
    BrandsModule,
    CategoriesModule,
    CustomersModule,
    ExpensesModule,
    FixedExpensesModule,
    MembershipsModule,
    LoansModule,
    StorageModule,
    ParkingModule,
    PropertiesModule,
    PropertyOwnersModule,
    LeadsModule,
    InventoryModule,
    SearchModule,
    StockRequestsModule,
    NotificationsModule,
    PlatformPaymentModule,
    SupportModule,
    AssetsModule,
    LedgerAccountsModule,
    AccountingModule,
    TaxModule,
    AccountantModule,
    PartiesModule,
    LocalsModule,
    ProvidersModule,
    SalesModule,
    UsersModule,
    VariantsModule,
    EnumsModule,
    EcommerceModule,
    StoreReviewsModule,
    WompiModule,
    CompaniesModule,
    ServicesModule,
    AppointmentsModule,
    MesasModule,
    EmployeeChargesModule,
    PushModule,
    PayablesModule,
    ComandasModule,
    SuppliesModule,
    RecipesModule,
    BankModule,
    CashModule,
    PurchasesModule,
    QuotesModule,
    ReturnsModule,
    WebsiteModule,
    StatisticsModule,
    FiscalModule,
    ExpenseCategoriesModule,
    ChargeCategoriesModule,
    PaymentMethodsModule,
    FinancingModule,
    BlogModule,
    UnitsOfMeasureModule,
    CustomerSegmentsModule,
    RestDaysModule,
    AuditModule,
    CouponsModule,
    AnnouncementsModule,
    BusinessTypesModule,
    ClinicalModule,
    SubscriptionModule,
    RealtimeModule,
    VersionModule,
  ],
  providers: [
    // Aplica el rate-limiting a todas las rutas
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Bloqueo por impago en tiempo real: rechaza escrituras si la empresa venció.
    { provide: APP_INTERCEPTOR, useClass: SubscriptionInterceptor },
  ],
})
export class AppModule {}
